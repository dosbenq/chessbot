"""The king-bucketed evaluation network, PyTorch version.  Training only: never import this at play time.

The function is specified in ``chessbot/nn/kb_features.py`` (sections 1 and 3); ``kb_infer.py`` reproduces
it in NumPy from the arrays returned by ``KBNet.export_arrays``.

Training reads the stored dataset rows: ``rows`` is ``(B, 32)`` int64, the ``us`` view of the side to
move in the 768 layout of ``features.py`` padded with 768.  Everything else (the view of the other side,
the king buckets, the mirroring, the output head) is derived on the device by ``derive_inputs``, so
no extra data has to be stored and no per-position Python runs while training.

Three implementations of the first layer (a sum of at most 32 table rows per view) are selectable
because their speed differs a lot between devices; all compute the same function:

* ``gather``  ``table[idx].sum(1)``: index lookup then a reduction over the 32 slots (default on ``mps``)
* ``bag``     ``torch.nn.functional.embedding_bag(mode="sum")``
* ``dense``   a multi-hot matrix times the table
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from chessbot.nn import kb_features as KF
from chessbot.nn.kb_infer import OUT_SCALE, WEIGHT_KEYS, weight_shapes

DEFAULT_K = 400.0
PAD_RAW = KF.PAD_RAW


def derive_inputs(rows: torch.Tensor, bucket_tab: torch.Tensor, mask_tab: torch.Tensor, num_buckets: int):
    """``(us_idx, them_idx, head)`` from ``rows`` ``(B, 32)`` int64.  Padding becomes ``num_buckets * 768``."""
    pad = num_buckets * KF.PER_BUCKET
    real_us = rows < PAD_RAW
    them = torch.where(real_us, ((rows + 384) % 768) ^ 56, torch.full_like(rows, PAD_RAW))
    views = []
    for a in (rows, them):
        real = a < PAD_RAW
        is_king = (a >= KF.OWN_KING_LO) & (a < KF.OWN_KING_HI)
        k = torch.where(is_king, a - KF.OWN_KING_LO, torch.zeros_like(a)).sum(1)
        bucket = bucket_tab[k]
        mask = mask_tab[k]
        idx = bucket[:, None] * KF.PER_BUCKET + (a ^ mask[:, None])
        views.append(torch.where(real, idx, torch.full_like(idx, pad)))
    n = real_us.sum(1)
    head = ((n - 2).clamp(min=0) // 4).clamp(max=KF.NUM_OUTPUT_HEADS - 1)
    return views[0], views[1], head


class KBNet(nn.Module):
    def __init__(self, hidden: int = 512, num_buckets: int = 8, mode: str = "gather") -> None:
        super().__init__()
        if mode not in ("gather", "bag", "dense"):
            raise ValueError("mode must be 'gather', 'bag' or 'dense'")
        heads, l2, l3 = KF.NUM_OUTPUT_HEADS, KF.L2_SIZE, KF.L3_SIZE
        self.hidden, self.num_buckets, self.mode = hidden, num_buckets, mode
        self.pad = num_buckets * KF.PER_BUCKET
        self.table = nn.Parameter(torch.empty(self.pad + 1, hidden))  # last row: zero, the padding row
        self.bias = nn.Parameter(torch.empty(hidden))
        self.l2w = nn.Parameter(torch.empty(heads * l2, 2 * hidden))
        self.l2b = nn.Parameter(torch.zeros(heads * l2))
        self.l3w = nn.Parameter(torch.empty(heads * l3, l2))
        self.l3b = nn.Parameter(torch.zeros(heads * l3))
        self.outw = nn.Parameter(torch.empty(heads, l3))
        self.outb = nn.Parameter(torch.zeros(heads))
        self.register_buffer("bucket_tab", torch.from_numpy(KF.bucket_table(num_buckets)))
        self.register_buffer("mask_tab", torch.from_numpy(KF.mirror_table()))
        self.reset_parameters()

    def reset_parameters(self) -> None:
        with torch.no_grad():
            self.table.normal_(0.0, 0.05)
            self.table[self.pad].zero_()
            self.bias.fill_(0.3)
            self.l2w.normal_(0.0, 1.0 / np.sqrt(2 * self.hidden) * 2)
            self.l3w.normal_(0.0, 1.0 / np.sqrt(KF.L2_SIZE))
            self.outw.normal_(0.0, 1.0 / np.sqrt(KF.L3_SIZE))

    def _first_layer(self, idx: torch.Tensor) -> torch.Tensor:
        if self.mode == "gather":
            return F.embedding(idx, self.table, padding_idx=self.pad).sum(1) + self.bias
        if self.mode == "bag":
            return F.embedding_bag(idx, self.table, mode="sum", padding_idx=self.pad) + self.bias
        hot = torch.zeros(idx.shape[0], self.pad + 1, device=idx.device, dtype=self.table.dtype)
        hot.scatter_(1, idx, 1.0)
        return hot[:, : self.pad] @ self.table[: self.pad] + self.bias

    def forward(self, rows: torch.Tensor) -> torch.Tensor:
        """Centipawns from the side to move's point of view, shape ``(B,)``.  ``rows``: ``(B, 32)`` int64."""
        us, them, head = derive_inputs(rows, self.bucket_tab, self.mask_tab, self.num_buckets)
        return self.forward_inputs(us, them, head)

    def forward_inputs(self, us: torch.Tensor, them: torch.Tensor, head: torch.Tensor) -> torch.Tensor:
        b = us.shape[0]
        a = torch.cat([self._first_layer(us), self._first_layer(them)], dim=1).clamp(0.0, 1.0)
        v = a * a
        rng = torch.arange(b, device=v.device)
        heads, l2, l3 = KF.NUM_OUTPUT_HEADS, KF.L2_SIZE, KF.L3_SIZE
        h1 = (v @ self.l2w.t() + self.l2b).view(b, heads, l2)[rng, head].clamp(0.0, 1.0)
        h2 = (h1 @ self.l3w.t() + self.l3b).view(b, heads, l3)[rng, head].clamp(0.0, 1.0)
        out = (h2 @ self.outw.t() + self.outb)[rng, head]
        return OUT_SCALE * out

    # ---- export ---------------------------------------------------------------------------------

    def export_arrays(self) -> dict[str, np.ndarray]:
        heads, l2, l3, h = KF.NUM_OUTPUT_HEADS, KF.L2_SIZE, KF.L3_SIZE, self.hidden

        def np_(t: torch.Tensor) -> np.ndarray:
            return t.detach().cpu().numpy()

        arrays = {
            "ft_weight": np_(self.table)[: self.pad],
            "ft_bias": np_(self.bias),
            "l2_weight": np_(self.l2w).reshape(heads, l2, 2 * h),
            "l2_bias": np_(self.l2b).reshape(heads, l2),
            "l3_weight": np_(self.l3w).reshape(heads, l3, l2),
            "l3_bias": np_(self.l3b).reshape(heads, l3),
            "out_weight": np_(self.outw),
            "out_bias": np_(self.outb),
        }
        arrays = {k: np.ascontiguousarray(v, dtype=np.float32) for k, v in arrays.items()}
        assert tuple(arrays) == WEIGHT_KEYS
        for key, shape in weight_shapes(self.num_buckets, h).items():
            assert arrays[key].shape == shape, key
        return arrays

    @classmethod
    def from_arrays(cls, arrays: dict[str, np.ndarray], mode: str = "gather") -> "KBNet":
        hidden = int(arrays["ft_bias"].shape[0])
        net = cls(hidden, arrays["ft_weight"].shape[0] // KF.PER_BUCKET, mode)
        heads, l2, l3 = KF.NUM_OUTPUT_HEADS, KF.L2_SIZE, KF.L3_SIZE

        def t(name: str, shape=None) -> torch.Tensor:
            x = torch.from_numpy(np.asarray(arrays[name], dtype=np.float32))
            return x.reshape(shape) if shape else x

        with torch.no_grad():
            net.table[: net.pad].copy_(t("ft_weight"))
            net.table[net.pad].zero_()
            net.bias.copy_(t("ft_bias"))
            net.l2w.copy_(t("l2_weight", (heads * l2, 2 * hidden)))
            net.l2b.copy_(t("l2_bias", (-1,)))
            net.l3w.copy_(t("l3_weight", (heads * l3, l2)))
            net.l3b.copy_(t("l3_bias", (-1,)))
            net.outw.copy_(t("out_weight"))
            net.outb.copy_(t("out_bias"))
        return net

    def parameter_count(self) -> int:
        """Parameters that are used (the zero padding row is not counted)."""
        return int(sum(p.numel() for p in self.parameters()) - self.hidden)


def to_result(cp: torch.Tensor, k: float = DEFAULT_K) -> torch.Tensor:
    return torch.sigmoid(cp / k)

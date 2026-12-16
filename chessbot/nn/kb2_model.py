"""The "kb2" evaluation network, PyTorch version.  Training only: never import this at play time.

The function is specified in ``docs/kb2-network.md`` (8 king buckets x 768 inputs, 1024 hidden units shared
by both views, SCReLU, 8 output heads chosen by piece count, no layers in between) and its integer
arithmetic in ``chessbot/nn/kb2_reference.py``.  Inputs and head come from ``kb_model.derive_inputs``.

Float function (cp, side to move's view)::

    acc_v = b1 + sum of W1 rows of the active inputs of view v
    a     = concat(clamp(acc_us, 0, 1)^2, clamp(acc_them, 0, 1)^2)
    cp    = 400 * (OUTW[head] . a + OUTB[head])

Quantisation-aware mode (``qat=True``): the forward pass uses the integer arithmetic of the contract with
straight-through rounding (round half away from zero, like ``kb2_reference.quantise``).  The training path
keeps float32 and drops the two final floors (a sub-centipawn difference); ``forward_exact`` runs the
contract to the letter in float64 and equals ``kb2_reference.evaluate_q`` exactly.
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from chessbot.nn import kb_features as KF
from chessbot.nn.kb2_reference import BUCKETS, HEADS, HIDDEN, QA, QB, WEIGHT_BOUND
from chessbot.nn.kb_model import derive_inputs

OUT_SCALE = 400.0
PAD_INDEX = BUCKETS * KF.PER_BUCKET  # the zero row of the table, used for padding slots
Y_UNIT = QA * QB  # 16,320: the unit of the integer output


def round_half_away(x: torch.Tensor) -> torch.Tensor:
    """Round half away from zero (what ``kb2_reference`` does); no gradient."""
    return torch.sign(x) * torch.floor(x.abs() + 0.5)


def ste_round(x: torch.Tensor, scale: float) -> torch.Tensor:
    """``round_half_away(x * scale)`` in the forward pass, the gradient of ``x * scale`` backwards."""
    z = x * scale
    return z + (round_half_away(z) - z).detach()


class Kb2Net(nn.Module):
    def __init__(self, mode: str = "bag", qat: bool = False) -> None:
        super().__init__()
        if mode not in ("gather", "bag", "dense"):
            raise ValueError("mode must be 'gather', 'bag' or 'dense'")
        self.mode, self.qat = mode, qat
        self.table = nn.Parameter(torch.empty(PAD_INDEX + 1, HIDDEN))  # last row: zeros (padding)
        self.bias = nn.Parameter(torch.empty(HIDDEN))
        self.outw = nn.Parameter(torch.empty(HEADS, 2 * HIDDEN))
        self.outb = nn.Parameter(torch.zeros(HEADS))
        self.register_buffer("bucket_tab", torch.from_numpy(KF.bucket_table(BUCKETS)))
        self.register_buffer("mask_tab", torch.from_numpy(KF.mirror_table()))
        self.reset_parameters()

    def reset_parameters(self) -> None:
        with torch.no_grad():
            self.table.normal_(0.0, 0.05)
            self.table[PAD_INDEX].zero_()
            self.bias.fill_(0.3)
            self.outw.normal_(0.0, 1.0 / np.sqrt(2 * HIDDEN) * 2)
            self.outb.zero_()
            self.clip_()

    @torch.no_grad()
    def clip_(self) -> None:
        """Keep W1, b1 and OUTW inside +-1.98 (the contract) and the padding row zero.  Call after every step."""
        self.table.clamp_(-WEIGHT_BOUND, WEIGHT_BOUND)
        self.table[PAD_INDEX].zero_()
        self.bias.clamp_(-WEIGHT_BOUND, WEIGHT_BOUND)
        self.outw.clamp_(-WEIGHT_BOUND, WEIGHT_BOUND)

    # ---- first layer ------------------------------------------------------------------------------

    def _sum_rows(self, idx: torch.Tensor, table: torch.Tensor) -> torch.Tensor:
        if self.mode == "gather":
            return F.embedding(idx, table, padding_idx=PAD_INDEX).sum(1)
        if self.mode == "bag":
            return F.embedding_bag(idx, table, mode="sum", padding_idx=PAD_INDEX)
        hot = torch.zeros(idx.shape[0], PAD_INDEX + 1, device=idx.device, dtype=table.dtype)
        hot.scatter_(1, idx, 1.0)
        return hot[:, :PAD_INDEX] @ table[:PAD_INDEX]

    # ---- forward ----------------------------------------------------------------------------------

    def forward(self, rows: torch.Tensor) -> torch.Tensor:
        """Centipawns, side to move's view, shape ``(B,)``.  ``rows``: ``(B, 32)`` int64 stored ``us`` rows."""
        us, them, head = derive_inputs(rows, self.bucket_tab, self.mask_tab, BUCKETS)
        return self.forward_inputs(us, them, head)

    def forward_inputs(self, us: torch.Tensor, them: torch.Tensor, head: torch.Tensor) -> torch.Tensor:
        if self.qat:
            return self._forward_qat(us, them, head)
        a = torch.cat([self._sum_rows(us, self.table) + self.bias, self._sum_rows(them, self.table) + self.bias], dim=1)
        v = a.clamp(0.0, 1.0)
        v = v * v
        w = self.outw[head]  # (B, 2H)
        return OUT_SCALE * ((v * w).sum(1) + self.outb[head])

    def _forward_qat(self, us: torch.Tensor, them: torch.Tensor, head: torch.Tensor) -> torch.Tensor:
        """Integer arithmetic of the contract in float32 (accumulators exact; the output sum has ~1e-7 relative error)."""
        table = ste_round(self.table, QA)
        b1 = ste_round(self.bias, QA)
        ow = ste_round(self.outw, QB)
        ob = ste_round(self.outb, QA * QB)
        c = torch.cat([self._sum_rows(us, table) + b1, self._sum_rows(them, table) + b1], dim=1).clamp(0.0, float(QA))
        s = ((c * c) * ow[head]).sum(1)
        y = s / QA + ob[head]
        return OUT_SCALE * y / Y_UNIT

    @torch.no_grad()
    def forward_exact(self, rows: torch.Tensor) -> torch.Tensor:
        """The contract to the letter (float64, floors included): equals ``kb2_reference.evaluate_q`` of the quantised
        weights.  Returns int64 centipawns.  Needs a device with float64 (CPU, CUDA)."""
        us, them, head = derive_inputs(rows, self.bucket_tab, self.mask_tab, BUCKETS)
        d = torch.float64
        table = round_half_away(self.table.to(d) * QA)
        b1 = round_half_away(self.bias.to(d) * QA)
        ow = round_half_away(self.outw.to(d) * QB)
        ob = round_half_away(self.outb.to(d) * (QA * QB))
        c = torch.cat([F.embedding(us, table, padding_idx=PAD_INDEX).sum(1) + b1,
                       F.embedding(them, table, padding_idx=PAD_INDEX).sum(1) + b1], dim=1).clamp(0, QA)
        s = ((c * c) * ow[head]).sum(1)  # exact: below 2^53
        y = torch.floor(s / QA) + ob[head]
        return torch.floor((400 * y + 8160) / (QA * QB)).to(torch.int64)

    # ---- export -----------------------------------------------------------------------------------

    def export_arrays(self) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """``(W1 (B*768, H), b1 (H,), OUTW (K, 2H), OUTB (K,))`` float32, the argument order of ``kb2_reference.quantise``."""
        def np_(t: torch.Tensor) -> np.ndarray:
            return np.ascontiguousarray(t.detach().cpu().numpy(), dtype=np.float32)

        return np_(self.table)[:PAD_INDEX].copy(), np_(self.bias), np_(self.outw), np_(self.outb)

    def load_arrays(self, w1: np.ndarray, b1: np.ndarray, outw: np.ndarray, outb: np.ndarray) -> "Kb2Net":
        with torch.no_grad():
            self.table[:PAD_INDEX].copy_(torch.from_numpy(np.asarray(w1, np.float32)))
            self.table[PAD_INDEX].zero_()
            self.bias.copy_(torch.from_numpy(np.asarray(b1, np.float32)))
            self.outw.copy_(torch.from_numpy(np.asarray(outw, np.float32)))
            self.outb.copy_(torch.from_numpy(np.asarray(outb, np.float32)))
        return self

    @classmethod
    def from_arrays(cls, w1, b1, outw, outb, mode: str = "gather", qat: bool = False) -> "Kb2Net":
        return cls(mode, qat).load_arrays(w1, b1, outw, outb)

    def parameter_count(self) -> int:
        return int(sum(p.numel() for p in self.parameters()) - HIDDEN)


def numpy_forward(w1: np.ndarray, b1: np.ndarray, outw: np.ndarray, outb: np.ndarray, us: list[int], them: list[int], head: int) -> float:
    """The float function in NumPy for one position (test oracle): ``us``/``them`` are lists of input indices."""
    total = 0.0
    parts = []
    for view in (us, them):
        acc = b1.astype(np.float64) + w1[list(view)].astype(np.float64).sum(axis=0)
        c = np.clip(acc, 0.0, 1.0)
        parts.append(c * c)
    a = np.concatenate(parts)
    total = float(np.dot(outw[head].astype(np.float64), a)) + float(outb[head])
    return OUT_SCALE * total

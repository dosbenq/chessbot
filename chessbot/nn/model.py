"""The evaluation network, PyTorch version.  Training only: never import this at play time.

Architecture (the simplest NNUE-style shape, see the pull request for the comparison):

    us, them   two lists of at most 32 feature indices in [0, 768), padded with PAD (768)
    a_us   = clip(b1 + sum of the rows of W1 selected by `us`,   0, 1)      # shared layer 768 -> H
    a_them = clip(b1 + sum of the rows of W1 selected by `them`, 0, 1)
    out    = OUT_SCALE * (w2 . [a_us, a_them] + b2)                          # 2H -> 1, centipawns

The first layer is a sum of at most 32 rows (an embedding bag).  It is implemented here
either with ``torch.nn.EmbeddingBag`` (padding index = PAD) or as a dense multi-hot
matrix product; both compute exactly the same function and are selected by ``mode``.

``chessbot/nn/infer.py`` (NumPy only) reproduces ``forward`` from the exported arrays.
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn

from chessbot.nn.features import NUM_FEATURES, PAD
from chessbot.nn.infer import HIDDEN_SIZES, OUT_SCALE, WEIGHT_KEYS

# Target mapping: both the label and the network output are mapped to an expected result
# ``sigmoid(cp / K)`` before the squared error.  See scripts/train_nn.py for the choice of K.
DEFAULT_K = 400.0


class EvalNet(nn.Module):
    def __init__(self, hidden: int = 128, mode: str = "bag") -> None:
        super().__init__()
        if hidden not in HIDDEN_SIZES:
            raise ValueError(f"hidden must be one of {HIDDEN_SIZES}")
        if mode not in ("bag", "dense"):
            raise ValueError("mode must be 'bag' or 'dense'")
        self.hidden = hidden
        self.mode = mode
        # Row PAD of the table is the zero row used by the padding sentinel.
        self.table = nn.Parameter(torch.empty(NUM_FEATURES + 1, hidden))
        self.bias = nn.Parameter(torch.empty(hidden))
        self.out = nn.Linear(2 * hidden, 1)
        self.reset_parameters()

    def reset_parameters(self) -> None:
        with torch.no_grad():
            self.table.normal_(0.0, 0.1)
            self.table[PAD].zero_()
            self.bias.fill_(0.5)
            self.out.weight.normal_(0.0, 1.0 / np.sqrt(2 * self.hidden))
            self.out.bias.zero_()

    def _first_layer(self, idx: torch.Tensor) -> torch.Tensor:
        if self.mode == "bag":
            # Padding rows are zero in the table; the bag also skips them for the gradient.
            return nn.functional.embedding_bag(idx, self.table, mode="sum", padding_idx=PAD) + self.bias
        hot = torch.zeros(idx.shape[0], NUM_FEATURES + 1, device=idx.device, dtype=self.table.dtype)
        hot.scatter_(1, idx, 1.0)
        return hot[:, :NUM_FEATURES] @ self.table[:NUM_FEATURES] + self.bias

    def forward(self, us: torch.Tensor, them: torch.Tensor) -> torch.Tensor:
        """Centipawns from the side to move's point of view, shape ``(B,)``.  Indices are int64."""
        a = torch.cat([self._first_layer(us), self._first_layer(them)], dim=1).clamp_(0.0, 1.0)
        return OUT_SCALE * self.out(a).squeeze(1)

    def export_arrays(self) -> dict[str, np.ndarray]:
        """The layer parameters as contiguous float32 arrays, keyed as ``infer.WEIGHT_KEYS``."""
        arrays = {
            "ft_weight": self.table.detach().cpu().numpy()[:NUM_FEATURES],
            "ft_bias": self.bias.detach().cpu().numpy(),
            "out_weight": self.out.weight.detach().cpu().numpy().reshape(-1),
            "out_bias": self.out.bias.detach().cpu().numpy().reshape(1),
        }
        arrays = {k: np.ascontiguousarray(v, dtype=np.float32) for k, v in arrays.items()}
        assert tuple(arrays) == WEIGHT_KEYS
        return arrays

    def parameter_count(self) -> int:
        """Parameters that are used (the zero padding row is not counted)."""
        return NUM_FEATURES * self.hidden + self.hidden + 2 * self.hidden + 1

    @classmethod
    def from_arrays(cls, arrays: dict[str, np.ndarray], mode: str = "bag") -> "EvalNet":
        hidden = int(arrays["ft_bias"].shape[0])
        net = cls(hidden, mode)
        with torch.no_grad():
            net.table[:NUM_FEATURES].copy_(torch.from_numpy(np.asarray(arrays["ft_weight"])))
            net.table[PAD].zero_()
            net.bias.copy_(torch.from_numpy(np.asarray(arrays["ft_bias"])))
            net.out.weight.copy_(torch.from_numpy(np.asarray(arrays["out_weight"])).reshape(1, -1))
            net.out.bias.copy_(torch.from_numpy(np.asarray(arrays["out_bias"])))
        return net


def to_result(cp: torch.Tensor, k: float = DEFAULT_K) -> torch.Tensor:
    """Map centipawns to the expected-result scale used by the loss."""
    return torch.sigmoid(cp / k)

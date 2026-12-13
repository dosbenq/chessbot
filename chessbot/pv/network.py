"""The policy-and-value network (PyTorch).  Imported only by the pilot's own code.

A residual tower on the 8x8 board with two heads:

* **policy**: a 3x3 convolution, then every square gets a query and a key vector; the logit of the
  move ``from -> to`` is ``q[from] . k[to] / sqrt(d)`` plus a bias per move and a bias for each of the
  three underpromotion-or-queen piece types, read off for Leela's 1,858 moves.  No fully connected
  layer over the board, so the head is small however wide the tower is.
* **value**: a 1x1 convolution, a hidden layer and three logits (win, draw, loss for the side to move).

Weights hold layer parameters only (``state_dict`` plus the three integers that shape the network).
"""

from __future__ import annotations

import math
from pathlib import Path

import chess
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from chessbot.nn import lc0_format as L
from chessbot.pv.encoding import NUM_MOVES, NUM_PLANES, compact_to_planes

_PROMO_TYPE = {None: 0, chess.QUEEN: 1, chess.ROOK: 2, chess.BISHOP: 3}


class ResBlock(nn.Module):
    def __init__(self, channels: int) -> None:
        super().__init__()
        self.c1 = nn.Conv2d(channels, channels, 3, padding=1, bias=False)
        self.b1 = nn.BatchNorm2d(channels)
        self.c2 = nn.Conv2d(channels, channels, 3, padding=1, bias=False)
        self.b2 = nn.BatchNorm2d(channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = F.relu(self.b1(self.c1(x)))
        y = self.b2(self.c2(y))
        return F.relu(x + y)


class PVNet(nn.Module):
    def __init__(self, channels: int = 64, blocks: int = 6, qk_dim: int = 32, value_hidden: int = 128) -> None:
        super().__init__()
        self.config = {"channels": channels, "blocks": blocks, "qk_dim": qk_dim, "value_hidden": value_hidden}
        self.stem = nn.Sequential(nn.Conv2d(NUM_PLANES, channels, 3, padding=1, bias=False), nn.BatchNorm2d(channels), nn.ReLU())
        self.tower = nn.Sequential(*[ResBlock(channels) for _ in range(blocks)])
        self.pol_conv = nn.Sequential(nn.Conv2d(channels, channels, 3, padding=1, bias=False), nn.BatchNorm2d(channels), nn.ReLU())
        self.q = nn.Conv2d(channels, qk_dim, 1)
        self.k = nn.Conv2d(channels, qk_dim, 1)
        self.qk_dim = qk_dim
        self.move_bias = nn.Parameter(torch.zeros(NUM_MOVES))
        self.promo_bias = nn.Parameter(torch.zeros(3))
        pair = torch.tensor([a * 64 + b for a, b, _ in L.POLICY_MOVES], dtype=torch.long)
        promo = torch.tensor([_PROMO_TYPE[p] for _, _, p in L.POLICY_MOVES], dtype=torch.long)
        self.register_buffer("pair_index", pair, persistent=False)
        self.register_buffer("promo_type", promo, persistent=False)
        self.val_conv = nn.Sequential(nn.Conv2d(channels, 32, 1, bias=False), nn.BatchNorm2d(32), nn.ReLU())
        self.val_fc1 = nn.Linear(32 * 64, value_hidden)
        self.val_fc2 = nn.Linear(value_hidden, 3)

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        """``x``: (B, NUM_PLANES, 8, 8).  Returns policy logits (B, 1858) and value logits (B, 3: win, draw, loss)."""
        h = self.tower(self.stem(x))
        p = self.pol_conv(h)
        b = p.shape[0]
        q = self.q(p).flatten(2).transpose(1, 2)  # (B, 64, d), square = rank * 8 + file
        k = self.k(p).flatten(2).transpose(1, 2)
        pairs = torch.bmm(q, k.transpose(1, 2)).reshape(b, 4096) / math.sqrt(self.qk_dim)
        bias = torch.cat([self.promo_bias.new_zeros(1), self.promo_bias])[self.promo_type]
        logits = pairs[:, self.pair_index] + bias + self.move_bias
        v = self.val_conv(h).flatten(1)
        value = self.val_fc2(F.relu(self.val_fc1(v)))
        return logits, value


def parameter_count(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())


def save_checkpoint(path: Path, model: PVNet, extra: dict | None = None) -> None:
    tmp = Path(str(path) + ".tmp")
    torch.save({"config": model.config, "state": model.state_dict(), "extra": extra or {}}, tmp)
    tmp.replace(path)


def load_model(path: str | Path, device: str = "cpu") -> PVNet:
    blob = torch.load(path, map_location="cpu", weights_only=True)
    model = PVNet(**blob["config"])
    model.load_state_dict(blob["state"])
    return model.to(device).eval()


def to_input(compact: dict[str, np.ndarray], device: str | torch.device) -> torch.Tensor:
    return torch.from_numpy(compact_to_planes(compact["planes"], compact["castle"], compact["ep"], compact["rule50"])).to(device)


def wdl_to_q(value_logits: torch.Tensor) -> torch.Tensor:
    """Win minus loss, from the value logits (win, draw, loss)."""
    p = torch.softmax(value_logits, dim=-1)
    return p[:, 0] - p[:, 2]

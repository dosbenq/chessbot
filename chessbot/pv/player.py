"""The experimental ``Player``: the policy-and-value network searched by batched PUCT.

PyTorch is imported here, at play time, for this player only (issue #98 allows it; the rule that keeps
PyTorch out of the engine is unchanged).  The network's only input is the position.  The limit is a
playout count.  The module imports nothing from ``chessbot.engine`` and is imported by nothing in the
engine or the arena's default paths.

``PVPlayer`` is plain data until first use (weights path, limits, device), so it can be pickled and
built per worker; the loaded network is cached per process.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import chess
import numpy as np
import torch

from chessbot.pv.encoding import NUM_MOVES, Compact, stack_compact
from chessbot.pv.network import PVNet, load_model, to_input
from chessbot.pv.search import Search, SearchResult

_MODELS: dict[tuple[str, str], PVNet] = {}


def cached_model(weights: str, device: str) -> PVNet:
    key = (str(Path(weights).resolve()), device)
    if key not in _MODELS:
        _MODELS[key] = load_model(weights, device)
    return _MODELS[key]


class TorchEvaluator:
    """``(compacts, legal_indices) -> (priors, values)`` for ``chessbot.pv.search``, on ``device``."""

    def __init__(self, model: PVNet, device: str = "cpu") -> None:
        self.model = model
        self.device = device
        self.positions = 0
        self.calls = 0

    def __call__(self, compacts: Sequence[Compact], legal_indices: Sequence[np.ndarray]):
        n = len(compacts)
        x = to_input(stack_compact(list(compacts)), self.device)
        mask = np.zeros((n, NUM_MOVES), dtype=bool)
        for i, idx in enumerate(legal_indices):
            mask[i, idx] = True
        with torch.inference_mode():
            logits, value = self.model(x)
            logits = logits.masked_fill(~torch.from_numpy(mask).to(self.device), float("-inf"))
            priors = torch.softmax(logits, dim=1).cpu().numpy()
            wdl = torch.softmax(value, dim=1).cpu().numpy()
        self.positions += n
        self.calls += 1
        q = wdl[:, 0] - wdl[:, 2]
        return [priors[i, idx] for i, idx in enumerate(legal_indices)], [float(v) for v in q]


class PVPlayer:
    """``chessbot.player.Player`` that searches with the network for a fixed number of playouts."""

    def __init__(
        self,
        weights: str,
        playouts: int = 800,
        batch_size: int = 16,
        device: str = "cpu",
        c_puct: float = 1.5,
        fpu_reduction: float = 0.25,
        name: str | None = None,
    ) -> None:
        self.weights = str(weights)
        self.playouts = playouts
        self.batch_size = batch_size
        self.device = device
        self.c_puct = c_puct
        self.fpu_reduction = fpu_reduction
        # Never a directory: results are published.  The weights' file stem identifies the network.
        self.name = name or f"pv:{Path(self.weights).stem}@playouts={playouts}"
        self.last: SearchResult | None = None
        self._search: Search | None = None
        self._evaluator: TorchEvaluator | None = None

    def __getstate__(self) -> dict:
        state = self.__dict__.copy()
        state.update(_search=None, _evaluator=None, last=None)
        return state

    def _build(self) -> Search:
        if self._search is None:
            self._evaluator = TorchEvaluator(cached_model(self.weights, self.device), self.device)
            self._search = Search(self._evaluator, self.playouts, self.batch_size, self.c_puct, self.fpu_reduction)
        return self._search

    def new_game(self) -> None:
        self._build()  # the tree is rebuilt for every move, so there is nothing to reset

    def choose_move(self, board: chess.Board) -> chess.Move:
        self.last = self._build().search(board)
        if self.last.move is None:
            raise ValueError("choose_move called on a position with no legal moves")
        return self.last.move

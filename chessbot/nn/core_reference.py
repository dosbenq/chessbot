"""The compiled core's network evaluation, written again in NumPy, bit for bit.

``core/nnue.hpp`` defines the value the compiled engine sees for a position.  This module
computes the same value with the same arithmetic, so the Python engine
(``Searcher(evaluate=CoreNetworkEvaluator(path))``) and the compiled engine with
``setoption name EvalFile`` are one engine, search for search (tests/test_core_wired.py,
scripts/run_core_wired.py).  It is not ``chessbot.nn.infer``: that evaluator sums float32 in
BLAS order and agrees with the core only to float32 rounding (about 1e-3 cp).  This one agrees
exactly:

* every float32 first-layer weight and bias ``w`` becomes the int64 ``rint(w * 2^40)``
  (the scaling is exact; ``rint`` rounds to nearest, ties to even, like ``llrint``);
* a view's sums are the bias plus one row per piece, in int64 (exact, so the order is free);
* the output layer is evaluated in float64: ``x = clip(acc * 2^-40, 0, 1)`` (exact), the
  products ``x * w2`` one by one, summed strictly in index order with ``cumsum`` (which is
  sequential, not pairwise), the side to move's view first; ``cp = 400 * (sum + b2)``;
* the integer is ``cp`` clamped to ``+-2^30`` and rounded to nearest, ties to even;
* what the search sees is that integer clamped to ``+-STATIC_SCORE_LIMIT``, which is
  strictly inside the non-mate range, so a network can never report a mate.

NumPy and python-chess only.  Nothing here may import PyTorch or anything else from the
``train`` dependency group.
"""

from __future__ import annotations

from pathlib import Path

import chess
import numpy as np

from chessbot.engine.search import MATE_BOUND
from chessbot.nn.infer import DEFAULT_WEIGHTS, HIDDEN_SIZES, NetworkEvaluator, load_weights

FIXED_SHIFT = 40  # first-layer accumulators count units of 2^-40
OUT_SCALE = 400.0
MAX_WEIGHT = 64.0  # the loader and exporter of the core refuse larger first-layer weights
OUTPUT_LIMIT = 2.0**30  # bound on |cp| before rounding; the core's loader enforces it on the weights
# The largest magnitude the search is shown.  core/search.hpp: max_static_score.  One below the
# first value the search takes for a mate (MATE_BOUND = 30000 - 128 is the last non-mate).
STATIC_SCORE_LIMIT = MATE_BOUND - 1


def round_centipawns(value: float) -> int:
    """cp rounded to nearest (ties to even) after clamping to +-2^30: ``nnue::round_centipawns``."""
    if value != value:
        return 0
    return round(max(-OUTPUT_LIMIT, min(OUTPUT_LIMIT, value)))


def clamp_static(centipawns: int) -> int:
    """The clamp the core's adapter applies before the search sees a score."""
    return max(-STATIC_SCORE_LIMIT, min(STATIC_SCORE_LIMIT, centipawns))


def to_fixed(weights: np.ndarray) -> np.ndarray:
    """float32 -> int64 units of 2^-40, rounding to nearest even (``to_fixed`` in nnue.cpp)."""
    return np.rint(np.ldexp(np.asarray(weights, dtype=np.float32).astype(np.float64), FIXED_SHIFT)).astype(np.int64)


class CoreNetworkEvaluator:
    """``board -> int`` centipawns for the side to move, as the compiled core computes them.

    ``evaluate_float(board)`` is the unrounded, unclamped value of the output layer (the number
    the core's ``nnue_check eval`` prints), ``evaluate(board)`` the rounded integer, and calling the
    object gives the clamped integer the search uses.  Weights load lazily from an ``.npz`` file in
    the format of ``chessbot/nn/weights/eval_net.npz``; pickling sends only the path.
    """

    def __init__(self, weights_path: str | Path | None = None) -> None:
        self._path = Path(weights_path) if weights_path is not None else DEFAULT_WEIGHTS
        self._ready = False

    def __getstate__(self) -> dict:
        return {"_path": self._path}

    def __setstate__(self, state: dict) -> None:
        self._path = state["_path"]
        self._ready = False

    @property
    def weights_path(self) -> Path:
        return self._path

    def _load(self) -> None:
        arrays = load_weights(self._path)
        self.hidden = arrays["ft_bias"].shape[0]
        if self.hidden not in HIDDEN_SIZES:  # load_weights checks this too
            raise ValueError(f"{self._path}: hidden size {self.hidden}")
        for key in ("ft_weight", "ft_bias"):
            if not np.isfinite(arrays[key]).all() or np.abs(arrays[key]).max() > MAX_WEIGHT:
                raise ValueError(f"{self._path}: {key} is not finite or exceeds {MAX_WEIGHT}")
        out_weight = arrays["out_weight"].astype(np.float64)
        out_bias = float(arrays["out_bias"][0])
        if not np.isfinite(out_weight).all() or not np.isfinite(out_bias):
            raise ValueError(f"{self._path}: non-finite output layer")
        if OUT_SCALE * (np.abs(out_weight).sum() + abs(out_bias)) > OUTPUT_LIMIT:
            raise ValueError(f"{self._path}: output layer too large: 400 * (sum|w| + |b|) exceeds 2^30")
        self._weight = to_fixed(arrays["ft_weight"])
        self._bias = to_fixed(arrays["ft_bias"])
        self._out_weight = out_weight
        self._out_bias = out_bias
        self._ready = True

    def evaluate_float(self, board: chess.Board) -> float:
        """Unrounded centipawns for the side to move: the core's ``evaluate_float``."""
        if not self._ready:
            self._load()
        us, them = NetworkEvaluator._active_features(board)
        weight = self._weight
        acc = np.concatenate((self._bias + weight.take(us, 0).sum(axis=0), self._bias + weight.take(them, 0).sum(axis=0)))
        x = np.clip(np.ldexp(acc.astype(np.float64), -FIXED_SHIFT), 0.0, 1.0)
        products = x * self._out_weight
        return OUT_SCALE * (float(np.cumsum(products)[-1]) + self._out_bias)

    def evaluate(self, board: chess.Board) -> int:
        """Rounded centipawns, not clamped: the core's ``nnue::Evaluator::evaluate``."""
        return round_centipawns(self.evaluate_float(board))

    def __call__(self, board: chess.Board) -> int:
        """What the search sees: ``evaluate`` clamped strictly inside the non-mate range."""
        return clamp_static(self.evaluate(board))


__all__ = ["CoreNetworkEvaluator", "STATIC_SCORE_LIMIT", "clamp_static", "round_centipawns", "to_fixed"]

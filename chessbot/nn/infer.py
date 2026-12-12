"""Play-time evaluation by the trained network.  NumPy and python-chess only.

``NetworkEvaluator`` is called with a ``chess.Board`` and returns an ``int``: centipawns from
the side to move's point of view, the shape of the engine's ``evaluate`` hook.  It looks at the
current position only (piece placement and the side to move), holds nothing keyed by position,
and is deterministic.  ``evaluator(board) == evaluator(board.mirror())`` holds exactly because
both boards produce the same two index lists, hence the same floating-point operations.

The weights (``weights/eval_net.npz``) hold only the four layer arrays named in
``WEIGHT_KEYS``.  They load lazily, once per process; pickling an evaluator sends only the path,
so worker processes load their own copy on first use.

The function computed is the one in ``chessbot/nn/model.py`` (``EvalNet.forward``):

    a = clip(concat(b1 + sum(W1[us]), b1 + sum(W1[them])), 0, 1)
    cp = OUT_SCALE * (w2 . a + b2)

``features.features`` (the contract) lists the active indices as Python ints.  The method
``_active_features`` here derives the very same indices with a few NumPy calls on the bitboards
instead of a Python loop over pieces; tests prove the two agree.

This module must never import PyTorch.
"""

from __future__ import annotations

import sys
from pathlib import Path

import chess
import numpy as np

from chessbot.nn.features import NUM_FEATURES

HIDDEN_SIZES = (64, 128, 256)  # the sizes the evaluation network may have
OUT_SCALE = 400.0  # network output unit, in centipawns
WEIGHT_KEYS = ("ft_weight", "ft_bias", "out_weight", "out_bias")
DEFAULT_WEIGHTS = Path(__file__).resolve().parent / "weights" / "eval_net.npz"

_LITTLE_ENDIAN = sys.byteorder == "little"
_add_reduce = np.add.reduce  # bound once: attribute lookups are a visible share of a 15 microsecond call
_clip = np._core.umath.clip  # the ufunc behind np.clip, without its Python wrapper


def load_weights(path: str | Path) -> dict[str, np.ndarray]:
    """Read and validate a weights file; returns contiguous float32 arrays."""
    with np.load(path, allow_pickle=False) as data:
        if tuple(data.files) != WEIGHT_KEYS:
            raise ValueError(f"{path}: expected arrays {WEIGHT_KEYS}, found {tuple(data.files)}")
        arrays = {k: np.ascontiguousarray(data[k], dtype=np.float32) for k in WEIGHT_KEYS}
    hidden = arrays["ft_bias"].shape[0]
    expected = {
        "ft_weight": (NUM_FEATURES, hidden),
        "ft_bias": (hidden,),
        "out_weight": (2 * hidden,),
        "out_bias": (1,),
    }
    for key, shape in expected.items():
        if arrays[key].shape != shape:
            raise ValueError(f"{path}: {key} has shape {arrays[key].shape}, expected {shape}")
    if hidden not in HIDDEN_SIZES:
        raise ValueError(f"{path}: hidden size {hidden} not in {HIDDEN_SIZES}")
    return arrays


def _byte_permutations() -> np.ndarray:
    """For each side to move, which bytes of the 12 piece bitboards form the ``us`` and ``them`` rows.

    The 12 bitboards (8 bytes each, little endian: byte j is rank j) are ordered white pawn..king,
    black pawn..king.  A view of perspective White is the rows [white, black] as they are; a view of
    perspective Black is the rows [black, white] with every bitboard flipped vertically, i.e. its 8
    bytes reversed (square ^ 56 maps rank r to 7 - r and keeps the file).  Unpacking the bytes
    little-endian puts square s of row r at bit 64 * r + s, which is exactly the feature index.
    """
    def view(first: int, flipped: bool) -> np.ndarray:
        rows = [first * 6 + piece for piece in range(6)] + [(1 - first) * 6 + piece for piece in range(6)]
        return np.array(
            [row * 8 + (7 - j if flipped else j) for row in rows for j in range(8)], dtype=np.intp
        )

    white_view, black_view = view(0, False), view(1, True)
    return np.stack([np.stack([black_view, white_view]), np.stack([white_view, black_view])])  # index by board.turn


_PERM = _byte_permutations()


class NetworkEvaluator:
    """Callable ``board -> int`` centipawns for the side to move.  Picklable; lazy weights."""

    def __init__(self, weights_path: str | Path | None = None) -> None:
        self._path = Path(weights_path) if weights_path is not None else DEFAULT_WEIGHTS
        self._ready = False

    # ---- pickling: ship the path, never the arrays -------------------------------------------

    def __getstate__(self) -> dict:
        return {"_path": self._path}

    def __setstate__(self, state: dict) -> None:
        self._path = state["_path"]
        self._ready = False

    # ---- weights ----------------------------------------------------------------------------

    def _load(self) -> None:
        arrays = load_weights(self._path)
        self.hidden = arrays["ft_bias"].shape[0]
        self._weight = arrays["ft_weight"]
        self._bias = arrays["ft_bias"]
        self._bias2 = np.concatenate((self._bias, self._bias))  # one add for both perspectives
        self._out_weight = arrays["out_weight"]
        self._out_bias = float(arrays["out_bias"][0])
        self._ready = True

    @property
    def weights_path(self) -> Path:
        return self._path

    @property
    def parameter_count(self) -> int:
        if not self._ready:
            self._load()
        return int(self._weight.size + self._bias.size + self._out_weight.size + 1)

    # ---- evaluation -------------------------------------------------------------------------

    def evaluate_indices(self, us: list[int] | np.ndarray, them: list[int] | np.ndarray) -> float:
        """Unrounded centipawns from two lists of active feature indices (no padding)."""
        if not self._ready:
            self._load()
        return self._forward(us, them)

    def _forward(self, us, them) -> float:
        weight = self._weight
        acc = np.concatenate((_add_reduce(weight.take(us, 0)), _add_reduce(weight.take(them, 0))))
        acc += self._bias2
        _clip(acc, 0.0, 1.0, out=acc)  # clipped ReLU of the architecture
        return OUT_SCALE * (float(np.dot(acc, self._out_weight)) + self._out_bias)

    def evaluate_float(self, board: chess.Board) -> float:
        """Unrounded centipawns for the side to move."""
        if not self._ready:
            self._load()
        us, them = self._active_features(board)
        return self._forward(us, them)

    def __call__(self, board: chess.Board) -> int:
        if not self._ready:
            self._load()
        us, them = self._active_features(board)
        return round(self._forward(us, them))

    @staticmethod
    def _active_features(board: chess.Board) -> tuple[np.ndarray, np.ndarray]:
        """The contract's ``(us, them)`` index lists, as sorted int arrays, built from bitboards."""
        white, black = board.occupied_co[chess.WHITE], board.occupied_co[chess.BLACK]
        boards = np.array(
            [
                board.pawns & white, board.knights & white, board.bishops & white,
                board.rooks & white, board.queens & white, board.kings & white,
                board.pawns & black, board.knights & black, board.bishops & black,
                board.rooks & black, board.queens & black, board.kings & black,
            ],
            dtype=np.uint64,
        )
        if not _LITTLE_ENDIAN:  # pragma: no cover
            boards = boards.byteswap()
        bits = np.unpackbits(boards.view(np.uint8)[_PERM[int(board.turn)]], axis=1, bitorder="little")
        return np.flatnonzero(bits[0]), np.flatnonzero(bits[1])

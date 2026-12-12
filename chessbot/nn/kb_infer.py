"""Play-time evaluation by the king-bucketed network.  NumPy and python-chess only; never imports PyTorch.

``KBEvaluator`` is called with a ``chess.Board`` and returns an ``int``: centipawns from the side to
move's point of view, the shape of the engine's ``evaluate`` hook (``EnginePlayer(evaluate=...)``).  Its
only input is the current position (piece placement and side to move); it holds nothing keyed by position
and is deterministic.  The function computed is specified in ``kb_features.py`` (sections 1 and 3).

The weights file (``weights/eval_kb*.npz``) holds only the layer arrays named in ``WEIGHT_KEYS``.
The number of king buckets is ``ft_weight.shape[0] // 768`` (one layout per bucket count), the
width ``H`` is ``ft_bias.shape[0]``.  Pickling an evaluator sends only the path; the arrays load lazily.

``IncrementalAccumulators`` implements the incremental update of section 2 of the contract and is used by
the tests and by the speed table (cost of an update against a refresh); the Python engine does not use it
(its search calls ``evaluate(board)`` on arbitrary boards).
"""

from __future__ import annotations

import sys
from pathlib import Path

import chess
import numpy as np

from chessbot.nn import kb_features as KF

WEIGHT_KEYS = (
    "ft_weight", "ft_bias", "l2_weight", "l2_bias", "l3_weight", "l3_bias", "out_weight", "out_bias",
)
OUT_SCALE = KF.OUT_SCALE

_LITTLE_ENDIAN = sys.byteorder == "little"
_add_reduce = np.add.reduce
_clip = np._core.umath.clip  # the ufunc behind np.clip, without its Python wrapper


def weight_shapes(num_buckets: int, hidden: int) -> dict[str, tuple[int, ...]]:
    heads, l2, l3 = KF.NUM_OUTPUT_HEADS, KF.L2_SIZE, KF.L3_SIZE
    return {
        "ft_weight": (num_buckets * KF.PER_BUCKET, hidden),
        "ft_bias": (hidden,),
        "l2_weight": (heads, l2, 2 * hidden),
        "l2_bias": (heads, l2),
        "l3_weight": (heads, l3, l2),
        "l3_bias": (heads, l3),
        "out_weight": (heads, l3),
        "out_bias": (heads,),
    }


def load_weights(path: str | Path) -> dict[str, np.ndarray]:
    """Read and validate a weights file; returns contiguous float32 arrays."""
    with np.load(path, allow_pickle=False) as data:
        if tuple(data.files) != WEIGHT_KEYS:
            raise ValueError(f"{path}: expected arrays {WEIGHT_KEYS}, found {tuple(data.files)}")
        arrays = {k: np.ascontiguousarray(data[k], dtype=np.float32) for k in WEIGHT_KEYS}
    hidden = arrays["ft_bias"].shape[0]
    rows = arrays["ft_weight"].shape[0]
    num_buckets = rows // KF.PER_BUCKET
    if rows % KF.PER_BUCKET or num_buckets not in KF.SUPPORTED_BUCKETS:
        raise ValueError(f"{path}: ft_weight has {rows} rows; expected 768 x one of {KF.SUPPORTED_BUCKETS}")
    for key, shape in weight_shapes(num_buckets, hidden).items():
        if arrays[key].shape != shape:
            raise ValueError(f"{path}: {key} has shape {arrays[key].shape}, expected {shape}")
    return arrays


def random_weights(num_buckets: int, hidden: int, seed: int = 0) -> dict[str, np.ndarray]:
    """Random float32 weights of the right shapes (speed measurements and tests; not a trained network)."""
    rng = np.random.default_rng(seed)
    shapes = weight_shapes(num_buckets, hidden)
    scale = {"ft_weight": 0.1, "ft_bias": 0.1, "l2_weight": 1 / np.sqrt(2 * hidden), "l2_bias": 0.1,
             "l3_weight": 0.25, "l3_bias": 0.1, "out_weight": 0.17, "out_bias": 0.1}
    return {k: (rng.standard_normal(s) * scale[k]).astype(np.float32) for k, s in shapes.items()}


def _byte_permutations() -> np.ndarray:
    """Which bytes of the 12 piece bitboards form the view of each colour (see ``features.py``'s layout).

    Row ``r`` of the 12 bitboards (white pawn..king, black pawn..king) is 8 little-endian bytes, byte j =
    rank j.  The view of White is [white rows, black rows] as they are; the view of Black is [black rows,
    white rows] with every bitboard flipped vertically (8 bytes reversed).  Unpacking little-endian puts
    square s of row r at bit 64*r + s, i.e. at the 768-layout index.
    """
    def view(first: int, flipped: bool) -> np.ndarray:
        rows = [first * 6 + p for p in range(6)] + [(1 - first) * 6 + p for p in range(6)]
        return np.array([r * 8 + (7 - j if flipped else j) for r in rows for j in range(8)], dtype=np.intp)

    return np.stack([view(0, False), view(1, True)])


_PERM = _byte_permutations()  # row 0: White's view, row 1: Black's view
_PAIR = {chess.WHITE: _PERM[[0, 1]], chess.BLACK: _PERM[[1, 0]]}  # (us, them) byte selections by side to move
_BUCKET_TABLES: dict[int, tuple[np.ndarray, np.ndarray]] = {}


def _tables(num_buckets: int) -> tuple[np.ndarray, np.ndarray]:
    t = _BUCKET_TABLES.get(num_buckets)
    if t is None:
        # base offset (bucket * 768) and xor mask per own-king view square, as plain Python-int lookups
        t = (KF.bucket_table(num_buckets) * KF.PER_BUCKET, KF.mirror_table())
        _BUCKET_TABLES[num_buckets] = t
    return t


def board_views(board: chess.Board, num_buckets: int) -> tuple[np.ndarray, np.ndarray, int]:
    """``(us, them, n_pieces)``: the contract's inputs (``kb_features.kb_features``) as int arrays, from bitboards."""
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
    raw = boards.view(np.uint8)
    base_off, masks = _tables(num_buckets)
    turn = board.turn
    bits = np.unpackbits(raw[_PAIR[turn]], axis=1, bitorder="little")  # (2, 768): both views in one call
    cols = bits.nonzero()[1]  # row-major: the active inputs of the view of the side to move, then of the other
    n = len(cols) >> 1  # both views have one input per piece
    k0, k1 = board.king(turn), board.king(not turn)
    if not turn:
        k0 ^= 56
    else:
        k1 ^= 56
    return (cols[:n] ^ int(masks[k0])) + int(base_off[k0]), (cols[n:] ^ int(masks[k1])) + int(base_off[k1]), n


class KBEvaluator:
    """Callable ``board -> int`` centipawns for the side to move.  Picklable; lazy weights."""

    def __init__(self, weights_path: str | Path) -> None:
        self._path = Path(weights_path)
        self._ready = False

    def __getstate__(self) -> dict:
        return {"_path": self._path}

    def __setstate__(self, state: dict) -> None:
        self._path = state["_path"]
        self._ready = False

    def _load(self) -> None:
        a = load_weights(self._path)
        self._set(a)

    def _set(self, a: dict[str, np.ndarray]) -> None:
        self.hidden = a["ft_bias"].shape[0]
        self.num_buckets = a["ft_weight"].shape[0] // KF.PER_BUCKET
        self._w1 = a["ft_weight"]
        self._b2x = np.concatenate((a["ft_bias"], a["ft_bias"]))
        self._l2w, self._l2b = a["l2_weight"], a["l2_bias"]
        self._l3w, self._l3b = a["l3_weight"], a["l3_bias"]
        self._ow, self._ob = a["out_weight"], a["out_bias"]
        self._ready = True

    @classmethod
    def from_arrays(cls, arrays: dict[str, np.ndarray]) -> "KBEvaluator":
        """An evaluator over in-memory arrays (tests, speed measurements).  Not picklable."""
        self = cls.__new__(cls)
        self._path = Path("<memory>")
        self._set({k: np.ascontiguousarray(v, dtype=np.float32) for k, v in arrays.items()})
        return self

    @property
    def weights_path(self) -> Path:
        return self._path

    @property
    def parameter_count(self) -> int:
        if not self._ready:
            self._load()
        return int(sum(a.size for a in (self._w1, self._b2x[: self.hidden], self._l2w, self._l2b, self._l3w, self._l3b, self._ow, self._ob)))

    # ---- evaluation -----------------------------------------------------------------------------

    def forward_indices(self, us: np.ndarray, them: np.ndarray, n_pieces: int) -> float:
        """Unrounded centipawns from the two views' inputs (no padding) and the piece count."""
        if not self._ready:
            self._load()
        w = self._w1
        acc = np.concatenate((_add_reduce(w.take(us, 0)), _add_reduce(w.take(them, 0))))
        acc += self._b2x
        return self.head(acc, n_pieces)

    def head(self, acc: np.ndarray, n_pieces: int) -> float:
        """From the concatenated first-layer sums (``[us, them]``, bias included) to centipawns."""
        if not self._ready:
            self._load()
        _clip(acc, 0.0, 1.0, out=acc)
        acc *= acc  # squared clipped ReLU
        k = min(max(n_pieces - 2, 0) // 4, KF.NUM_OUTPUT_HEADS - 1)
        h1 = self._l2w[k].dot(acc)
        h1 += self._l2b[k]
        _clip(h1, 0.0, 1.0, out=h1)
        h2 = self._l3w[k].dot(h1)
        h2 += self._l3b[k]
        _clip(h2, 0.0, 1.0, out=h2)
        return OUT_SCALE * (float(self._ow[k].dot(h2)) + float(self._ob[k]))

    def evaluate_float(self, board: chess.Board) -> float:
        if not self._ready:
            self._load()
        us, them, n = board_views(board, self.num_buckets)
        return self.forward_indices(us, them, n)

    def __call__(self, board: chess.Board) -> int:
        return round(self.evaluate_float(board))


def make_evaluator(weights_path: str | Path) -> KBEvaluator:
    """The evaluation callable for ``EnginePlayer(evaluate=make_evaluator(path))``."""
    return KBEvaluator(weights_path)


class IncrementalAccumulators:
    """Reference implementation of the incremental update (contract section 2), in float32 or float64.

    ``acc[colour]`` is the first-layer sum (bias included) of the view of that colour.  ``push`` makes the
    move on the board and updates; ``pop`` restores.  ``column_ops`` counts first-layer column additions
    and subtractions, ``refreshes`` the number of views recomputed from the board.
    """

    def __init__(self, w1: np.ndarray, bias: np.ndarray, num_buckets: int, dtype=np.float64) -> None:
        self.w1, self.bias, self.num_buckets, self.dtype = w1, bias, num_buckets, dtype
        self.acc = {chess.WHITE: None, chess.BLACK: None}
        self._stack: list[dict] = []
        self.column_ops = 0
        self.refreshes = 0

    def refresh_view(self, board: chess.Board, colour: chess.Color) -> None:
        idx = KF.view_features(board, colour, self.num_buckets)
        self.acc[colour] = self.bias.astype(self.dtype) + self.w1[idx].astype(self.dtype).sum(axis=0)
        self.column_ops += len(idx)
        self.refreshes += 1

    def reset(self, board: chess.Board) -> None:
        for colour in (chess.WHITE, chess.BLACK):
            self.refresh_view(board, colour)

    def push(self, board: chess.Board, move: chess.Move) -> None:
        deltas = KF.move_deltas(board, move, self.num_buckets)
        self._stack.append({c: a.copy() for c, a in self.acc.items()})
        board.push(move)
        for colour, d in deltas.items():
            if d is None:
                self.refresh_view(board, colour)
                continue
            removed, added = d
            for i in removed:
                self.acc[colour] -= self.w1[i].astype(self.dtype)
            for i in added:
                self.acc[colour] += self.w1[i].astype(self.dtype)
            self.column_ops += len(removed) + len(added)

    def pop(self, board: chess.Board) -> None:
        board.pop()
        self.acc = self._stack.pop()

    def concatenated(self, board: chess.Board) -> np.ndarray:
        """``[acc of side to move, acc of the other side]`` as the head expects it."""
        return np.concatenate((self.acc[board.turn], self.acc[not board.turn])).astype(np.float32)

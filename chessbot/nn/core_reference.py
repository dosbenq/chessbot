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

import struct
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


# ---------------------------------------------------------------- the integer network

# core/nnue_int.hpp is the definition; this is the same arithmetic in NumPy.  Nothing below touches a
# floating-point number: the file holds integers and so does every step.
INT_MAGIC = b"CBNI"
INT_FORMAT_VERSION = 1
INT_FT_SHIFT = 7
INT_OUT_SHIFT = 12
INT_QA = 1 << INT_FT_SHIFT  # a first-layer value v stands for v / QA; activations are clipped to [0, QA]
INT_QB = 1 << INT_OUT_SHIFT  # an output weight w stands for w / QB
INT_FINAL_SHIFT = INT_FT_SHIFT + INT_OUT_SHIFT - 4  # 400 / (QA * QB) = 25 / 2^15
INT_FINAL_MUL = 25
INT_MAX_ACTIVE = 64  # at most one input per occupied square
INT_HEADER_BYTES = 40
_FNV_OFFSET, _FNV_PRIME, _MASK64 = 0xCBF29CE484222325, 0x100000001B3, (1 << 64) - 1


def fnv1a64(data: bytes) -> int:
    value = _FNV_OFFSET
    for byte in data:
        value = ((value ^ byte) * _FNV_PRIME) & _MASK64
    return value


def int_centipawns(total: int) -> int:
    """cp = floor((25 * S + 2^14) / 2^15), the floor of the exact rational (Python ints: ``>>`` floors)."""
    return (INT_FINAL_MUL * int(total) + (1 << (INT_FINAL_SHIFT - 1))) >> INT_FINAL_SHIFT


def int_bounds_violation(ft_weight: np.ndarray, ft_bias: np.ndarray, out_weight: np.ndarray) -> str | None:
    """Why the integer arrays could overflow, or None.  The loader of the core applies the same rules.

    First layer: for every hidden unit, bias + the 64 largest positive entries of its column <= 32767 and
    bias - the 64 largest negative ones >= -32768 (so any sum over at most 64 inputs is an int16).
    Output layer: QA * sum|out_weight| <= 2^31 - 1 (so any partial sum of products is an int32)."""
    weight = ft_weight.astype(np.int64)
    top = min(INT_MAX_ACTIVE, weight.shape[0])
    high = np.sort(np.maximum(weight, 0), axis=0)[-top:].sum(axis=0) + ft_bias
    low = ft_bias - np.sort(np.maximum(-weight, 0), axis=0)[-top:].sum(axis=0)
    if high.max() > 32767 or low.min() < -32768:
        unit = int(np.argmax(np.maximum(high - 32767, -32768 - low)))
        return (f"first-layer sums can overflow int16 (hidden unit {unit}: largest possible sum {int(high[unit])}, "
                f"smallest {int(low[unit])})")
    if INT_QA * int(np.abs(out_weight.astype(np.int64)).sum()) > 2**31 - 1:
        return "output layer too large: QA * sum|w| exceeds 2^31 - 1"
    return None


def decode_int_network(data: bytes, contract_inputs: dict[str, int] | None = None) -> dict:
    """Read and validate a ``CBNI`` file; raises ValueError exactly where the core's loader throws."""
    contract_inputs = contract_inputs or {"psq768-v1": 768}
    if len(data) < INT_HEADER_BYTES + 8 or data[:4] != INT_MAGIC:
        raise ValueError("not an integer network file")
    (stored,) = struct.unpack("<Q", data[-8:])
    if stored != fnv1a64(data[:-8]):
        raise ValueError("checksum mismatch")
    (version,) = struct.unpack("<I", data[4:8])
    contract = data[8:24].rstrip(b"\0").decode("ascii")
    inputs, hidden, ft_shift, out_shift = struct.unpack("<IIII", data[24:40])
    if version != INT_FORMAT_VERSION or contract not in contract_inputs or inputs != contract_inputs[contract]:
        raise ValueError("unsupported version or contract, or inconsistent input count")
    if hidden not in HIDDEN_SIZES or (ft_shift, out_shift) != (INT_FT_SHIFT, INT_OUT_SHIFT):
        raise ValueError("unsupported hidden size or scales")
    count = inputs * hidden + hidden + 2 * hidden
    if len(data) != INT_HEADER_BYTES + 2 * count + 4 + 8:
        raise ValueError("size does not match the header")
    flat = np.frombuffer(data, dtype="<i2", count=count, offset=INT_HEADER_BYTES)
    (out_bias,) = struct.unpack("<i", data[INT_HEADER_BYTES + 2 * count : INT_HEADER_BYTES + 2 * count + 4])
    arrays = {
        "ft_weight": flat[: inputs * hidden].reshape(inputs, hidden),
        "ft_bias": flat[inputs * hidden : inputs * hidden + hidden],
        "out_weight": flat[inputs * hidden + hidden :],
        "out_bias": out_bias,
    }
    problem = int_bounds_violation(arrays["ft_weight"], arrays["ft_bias"].astype(np.int64), arrays["out_weight"])
    if problem:
        raise ValueError(problem)
    return {"contract": contract, "inputs": inputs, "hidden": hidden, "checksum": stored, "arrays": arrays}


class CoreIntNetworkEvaluator:
    """``board -> int`` centipawns of the integer network, as ``core/nnue_int.hpp`` defines them.

    Loads a ``CBNI`` file (``scripts/export_net_for_core.py --format int``).  ``evaluate(board)`` is the
    unclamped integer, ``evaluate_sum(board)`` the integer ``S`` before the final scale, and calling the
    object gives what the search sees (clamped strictly inside the non-mate range).  Every step is integer
    arithmetic; the first-layer sums are taken modulo 2^16 as int16 (the loader's bounds make that exact
    for every board), the products and the output sum are exact in int64.
    """

    def __init__(self, path: str | Path) -> None:
        self._path = Path(path)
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
        info = decode_int_network(self._path.read_bytes())
        arrays = info["arrays"]
        self.hidden = info["hidden"]
        self._weight = arrays["ft_weight"].astype(np.int64)
        self._bias = arrays["ft_bias"].astype(np.int64)
        self._out_weight = arrays["out_weight"].astype(np.int64)
        self._out_bias = int(arrays["out_bias"])
        self._ready = True

    def accumulators(self, board: chess.Board) -> np.ndarray:
        """The two int16 first-layer sums, side to move's view first: shape (2, hidden)."""
        if not self._ready:
            self._load()
        us, them = NetworkEvaluator._active_features(board)
        rows = np.stack((self._bias + self._weight.take(us, 0).sum(axis=0), self._bias + self._weight.take(them, 0).sum(axis=0)))
        return rows.astype(np.int16)  # wraps modulo 2^16, as the core's lanes do

    def evaluate_sum(self, board: chess.Board) -> int:
        acc = self.accumulators(board).reshape(-1).astype(np.int64)
        return int(np.dot(np.clip(acc, 0, INT_QA), self._out_weight)) + self._out_bias

    def evaluate(self, board: chess.Board) -> int:
        return int_centipawns(self.evaluate_sum(board))

    def __call__(self, board: chess.Board) -> int:
        return clamp_static(self.evaluate(board))


__all__ = ["CoreNetworkEvaluator", "CoreIntNetworkEvaluator", "STATIC_SCORE_LIMIT", "clamp_static",
           "decode_int_network", "int_bounds_violation", "int_centipawns", "round_centipawns", "to_fixed"]

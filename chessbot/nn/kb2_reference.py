"""Integer reference of the "kb2" network (docs/kb2-network.md, section 2).

The oracle for the compiled core's kb2 evaluator: same file, same position, same centipawns.
NumPy and python-chess only (imported at play time by tools, never PyTorch).
"""

from __future__ import annotations

import struct
from pathlib import Path

import chess
import numpy as np

from chessbot.nn import kb_features as KF

MAGIC = b"CBK2"
VERSION = 1
QA = 255
QB = 64
BUCKETS = 8
HIDDEN = 1024
HEADS = 8
WEIGHT_BOUND = 1.98
_HEADER = struct.Struct("<4sIIIIII")


def fnv1a64(data: bytes) -> int:
    """FNV-1a 64 of ``data`` (a few seconds for a full kb2 file)."""
    h = 0xCBF29CE484222325
    prime = 0x100000001B3
    mask = 0xFFFFFFFFFFFFFFFF
    for b in memoryview(data):
        h = ((h ^ b) * prime) & mask
    return h


def _round(x: np.ndarray) -> np.ndarray:
    """Round half away from zero."""
    return np.sign(x) * np.floor(np.abs(x) + 0.5)


def quantise(w1: np.ndarray, b1: np.ndarray, outw: np.ndarray, outb: np.ndarray) -> dict[str, np.ndarray]:
    """Float arrays (W1 (B*768, H), b1 (H,), OUTW (K, 2H), OUTB (K,)) to the integer arrays of the file."""
    for name, a in (("W1", w1), ("b1", b1), ("OUTW", outw)):
        if np.max(np.abs(a)) > WEIGHT_BOUND + 1e-6:
            raise ValueError(f"{name} has a weight outside [-{WEIGHT_BOUND}, {WEIGHT_BOUND}]")
    return {
        "w1": _round(np.asarray(w1, np.float64) * QA).astype(np.int16),
        "b1": _round(np.asarray(b1, np.float64) * QA).astype(np.int16),
        "ow": _round(np.asarray(outw, np.float64) * QB).astype(np.int16),
        "ob": _round(np.asarray(outb, np.float64) * QA * QB).astype(np.int32),
    }


def encode(q: dict[str, np.ndarray]) -> bytes:
    check_shapes(q)
    body = _HEADER.pack(MAGIC, VERSION, BUCKETS, HIDDEN, HEADS, QA, QB)
    body += q["b1"].astype("<i2").tobytes() + q["w1"].astype("<i2").tobytes()
    body += q["ow"].astype("<i2").tobytes() + q["ob"].astype("<i4").tobytes()
    return body + struct.pack("<Q", fnv1a64(body))


def check_shapes(q: dict[str, np.ndarray]) -> None:
    expected = {"w1": (BUCKETS * 768, HIDDEN), "b1": (HIDDEN,), "ow": (HEADS, 2 * HIDDEN), "ob": (HEADS,)}
    for k, shape in expected.items():
        if q[k].shape != shape:
            raise ValueError(f"{k} has shape {q[k].shape}, expected {shape}")
    if np.max(np.abs(q["w1"].astype(np.int64))) > 505 or np.max(np.abs(q["b1"].astype(np.int64))) > 505:
        raise ValueError("first-layer value outside +-505")
    if np.max(np.abs(q["ow"].astype(np.int64))) > 127:
        raise ValueError("output weight outside +-127")


def decode(data: bytes) -> dict[str, np.ndarray]:
    if len(data) < _HEADER.size + 8 or data[:4] != MAGIC:
        raise ValueError("not a kb2 network file")
    magic, version, buckets, hidden, heads, qa, qb = _HEADER.unpack_from(data, 0)
    if (version, buckets, hidden, heads, qa, qb) != (VERSION, BUCKETS, HIDDEN, HEADS, QA, QB):
        raise ValueError("unsupported kb2 header")
    (stored,) = struct.unpack_from("<Q", data, len(data) - 8)
    if stored != fnv1a64(data[:-8]):
        raise ValueError("kb2 checksum mismatch")
    off = _HEADER.size
    def take(dtype: str, count: int):
        nonlocal off
        a = np.frombuffer(data, dtype=dtype, count=count, offset=off)
        off += a.nbytes
        return a
    q = {
        "b1": take("<i2", HIDDEN).copy(),
        "w1": take("<i2", BUCKETS * 768 * HIDDEN).reshape(BUCKETS * 768, HIDDEN).copy(),
        "ow": take("<i2", HEADS * 2 * HIDDEN).reshape(HEADS, 2 * HIDDEN).copy(),
        "ob": take("<i4", HEADS).copy(),
    }
    if off != len(data) - 8:
        raise ValueError("kb2 file has the wrong length")
    check_shapes(q)
    return q


def evaluate_q(q: dict[str, np.ndarray], board: chess.Board) -> int:
    """Centipawns, side to move's view, exactly as section 2 of docs/kb2-network.md."""
    us, them = KF.kb_features(board, BUCKETS)
    k = KF.output_head(KF.piece_count(board))
    w1 = q["w1"].astype(np.int64)
    s = 0
    for view, offset in ((us, 0), (them, HIDDEN)):
        acc = q["b1"].astype(np.int64) + w1[view].sum(axis=0)
        c = np.clip(acc, 0, QA)
        s += int(np.dot(c * c, q["ow"][k, offset:offset + HIDDEN].astype(np.int64)))
    y = s // QA + int(q["ob"][k])  # Python // is the mathematical floor
    return (400 * y + 8160) // 16320


class Kb2Reference:
    """Callable evaluator from a kb2 file (slow; for tests and tools)."""

    def __init__(self, path: str | Path) -> None:
        self.q = decode(Path(path).read_bytes())

    def __call__(self, board: chess.Board) -> int:
        return evaluate_q(self.q, board)

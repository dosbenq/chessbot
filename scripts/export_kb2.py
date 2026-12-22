"""Weights to a kb2 network file (``CBK2``), with a self-check against the float model.

    uv run --group train python scripts/export_kb2.py --weights RUN/weights.npz --out net.bin [--check-positions 500]

``--weights`` is a ``.npz`` with ``w1 b1 outw outb`` (as written by ``scripts/train_kb2.py``) or a training
checkpoint (``checkpoint.pt``).  The file is made by ``kb2_reference.quantise`` and ``encode``; then it is
decoded again, the integer arrays are compared with the quantised ones, and on seeded random positions
``kb2_reference.evaluate_q`` is compared with the float model (max and mean absolute difference in cp).
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

import chess
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from chessbot.nn import kb2_reference as REF  # noqa: E402
from chessbot.nn.features import encode  # noqa: E402

KEYS = ("w1", "b1", "outw", "outb")


def load_arrays(path: str | Path):
    """``(w1, b1, outw, outb)`` float32 arrays from a weights ``.npz`` or a checkpoint."""
    path = Path(path)
    if path.suffix == ".npz":
        with np.load(path, allow_pickle=False) as z:
            return tuple(np.asarray(z[k], np.float32) for k in KEYS)
    import torch

    ck = torch.load(path, map_location="cpu", weights_only=False)
    state = ck["model"] if "model" in ck else ck
    pad = REF.BUCKETS * 768
    return (state["table"][:pad].numpy().astype(np.float32), state["bias"].numpy().astype(np.float32),
            state["outw"].numpy().astype(np.float32), state["outb"].numpy().astype(np.float32))


def random_boards(count: int, seed: int, max_plies: int = 140) -> list[chess.Board]:
    """``count`` positions from seeded random games (the end of a game is skipped over)."""
    rng = random.Random(seed)
    out: list[chess.Board] = []
    while len(out) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, max_plies)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            out.append(board)
    return out


def export(arrays, out: str | Path | None, check_positions: int = 500, seed: int = 0) -> dict:
    """Quantise, encode, write (when ``out`` is given), decode again and compare with the float model."""
    import torch
    from chessbot.nn.kb2_model import Kb2Net

    w1, b1, outw, outb = arrays
    q = REF.quantise(w1, b1, outw, outb)
    data = REF.encode(q)
    if out is not None:
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        tmp = Path(out).with_name(Path(out).name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(out)
    back = REF.decode(data)
    for key in q:
        if not np.array_equal(back[key], q[key]):
            raise AssertionError(f"decode of the encoded file differs in {key}")
    net = Kb2Net.from_arrays(w1, b1, outw, outb, "gather").eval()
    boards = random_boards(check_positions, seed)
    rows = torch.from_numpy(np.stack([encode(b)[0] for b in boards]).astype(np.int64))
    with torch.no_grad():
        float_cp = net(rows).numpy().astype(np.float64)
    int_cp = np.array([REF.evaluate_q(back, b) for b in boards], dtype=np.float64)
    err = np.abs(int_cp - float_cp)
    return {"bytes": len(data), "fnv1a64": f"{int.from_bytes(data[-8:], 'little'):016x}", "positions": len(boards), "seed": seed,
            "max_abs_error_cp": float(err.max()), "mean_abs_error_cp": float(err.mean()),
            "mean_abs_cp": float(np.abs(float_cp).mean())}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--weights", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--check-positions", type=int, default=500)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    report = export(load_arrays(args.weights), args.out, args.check_positions, args.seed)
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

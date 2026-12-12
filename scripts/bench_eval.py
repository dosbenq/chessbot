"""Microseconds per call of the network evaluator and of a plain material count.

    uv run python scripts/bench_eval.py [--positions 2000] [--seed 0] [--repeats 7]

The positions are a fixed seeded set: random legal playouts from the start position of 0 to 120
plies, cut at the first game end, so the same seed gives the same boards on any machine.  Each
repeat times a full pass over the set; the table shows the best and the median repeat, per call.
Also shown: the cost of the contract's reference feature extraction, to see where the time goes.
Numbers depend on the machine and on what else is running; compare rows within one run.
"""

from __future__ import annotations

import argparse
import random
import statistics
import sys
import time
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from chessbot.nn.features import features  # noqa: E402
from chessbot.nn.infer import NetworkEvaluator  # noqa: E402

_VALUES = (
    (chess.PAWN, 100),
    (chess.KNIGHT, 300),
    (chess.BISHOP, 300),
    (chess.ROOK, 500),
    (chess.QUEEN, 900),
)


def material(board: chess.Board) -> int:
    """Plain material count in centipawns from the side to move's point of view (bitboard popcounts)."""
    us, them = board.occupied_co[board.turn], board.occupied_co[not board.turn]
    total = 0
    for piece_type, value in _VALUES:
        bits = board.pieces_mask(piece_type, chess.WHITE) | board.pieces_mask(piece_type, chess.BLACK)
        total += value * ((bits & us).bit_count() - (bits & them).bit_count())
    return total


def make_positions(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    boards: list[chess.Board] = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 120)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            boards.append(board.copy(stack=False))
    return boards


def time_per_call(fn, boards: list[chess.Board], repeats: int) -> tuple[float, float]:
    """(best, median) microseconds per call over ``repeats`` passes."""
    for board in boards[:50]:  # warm up (lazy weight loading, caches)
        fn(board)
    samples = []
    for _ in range(repeats):
        start = time.perf_counter()
        for board in boards:
            fn(board)
        samples.append((time.perf_counter() - start) / len(boards) * 1e6)
    return min(samples), statistics.median(samples)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--positions", type=int, default=2000)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--repeats", type=int, default=7)
    parser.add_argument("--weights", default=None, help="weights file (default: the committed one)")
    args = parser.parse_args()

    boards = make_positions(args.positions, args.seed)
    evaluator = NetworkEvaluator(args.weights)
    evaluator(boards[0])
    rows = [
        (f"network evaluator (H={evaluator.hidden})", evaluator),
        ("plain material count", material),
        ("contract feature extraction only (reference loop)", features),
        ("NetworkEvaluator._active_features only", NetworkEvaluator._active_features),
    ]
    mean_pieces = sum(len(b.piece_map()) for b in boards) / len(boards)
    print(f"{len(boards)} positions, seed {args.seed}, mean {mean_pieces:.1f} pieces, {args.repeats} repeats")
    print(f"{'what':<52} {'best us/call':>13} {'median us/call':>15}")
    for name, fn in rows:
        best, median = time_per_call(fn, boards, args.repeats)
        print(f"{name:<52} {best:>13.2f} {median:>15.2f}")


if __name__ == "__main__":
    main()

"""Reproduce the classical port checks. See core/README.md for the commands."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import statistics
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess
import chess.engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.match import match_summary, play_match
from chessbot.arena.openings import select_openings
from chessbot.engine.search import MATE, Searcher

BINARY = "core/chessbot-core"
SEED = 5601


def positions() -> list[str]:
    """Three hundred legal roots, from openings through sparse endings.

    Later positions come from capture-biased playouts to get varied material
    without fabricating boards. Each FEN starts a fresh search history.
    """
    rng = random.Random(SEED)
    pool = select_openings(128, SEED)
    roots = {}
    while len(roots) < 300:
        i = len(roots)
        board = chess.Board()
        for move in rng.choice(pool):
            board.push_uci(move)
        if i >= 40:
            target = rng.randint(20, 28) if i < 100 else rng.randint(5, 19)
            for _ in range(160):
                if chess.popcount(board.occupied) <= target or board.is_game_over():
                    break
                moves = list(board.generate_legal_captures()) if rng.random() < 0.75 else []
                board.push(rng.choice(moves or list(board.legal_moves)))
        if not board.is_game_over():
            roots.setdefault(board.fen(), None)
    return list(roots)


def reference(fen: str) -> tuple[str, list]:
    board = chess.Board(fen)
    rows = []
    for depth in range(1, 6):
        result = Searcher().search(board, depth=depth)
        rows.append([result.move.uci(), result.score, result.nodes])
    return fen, rows


def python_results(workers: int, path: Path):
    """Expensive reference run, separate from the port so it can be reused."""
    roots = positions()
    with ProcessPoolExecutor(workers) as pool, path.open("w") as output:
        for i, row in enumerate(pool.map(reference, roots), 1):
            print(json.dumps(row), file=output, flush=True)
            if i % 10 == 0:
                print(f"Python search: {i}/{len(roots)} roots", flush=True)


def parity(path: Path) -> dict:
    records = [json.loads(line) for line in path.read_text().splitlines()]
    if [fen for fen, _ in records] != positions():
        raise ValueError("incomplete or different set of reference positions")
    node_differences = []
    engine = chess.engine.SimpleEngine.popen_uci(BINARY)
    try:
        for fen, rows in records:
            if len(rows) != 5:
                raise ValueError(f"missing depth for {fen}")
            board = chess.Board(fen)
            for depth, (move, score, nodes) in enumerate(rows, 1):
                result = engine.play(board, chess.engine.Limit(depth=depth), info=chess.engine.INFO_ALL)
                actual = result.info["score"].relative
                distance = actual.mate()
                # UCI reports full moves, while Searcher uses ply distances.
                cp = actual.score() if distance is None else (
                    MATE - (2 * distance - 1) if distance > 0 else -MATE - 2 * distance
                )
                if (result.move.uci(), cp, result.info["depth"]) != (move, score, depth):
                    raise ValueError(f"{fen} depth {depth}: expected {move} {score}, got {result}")
                if result.info["nodes"] != nodes:
                    node_differences.append(f"{fen} depth {depth}: Python {nodes} nodes, C++ {result.info['nodes']}")
    finally:
        engine.quit()
    if node_differences:
        # Same engine means same node counts; a difference is a parity bug.
        raise SystemExit(f"parity FAILED: {len(node_differences)} node-count differences, first: "
                         f"{node_differences[0]}")
    return {"seed": SEED, "roots": len(records), "depths": [1, 2, 3, 4, 5],
            "matching_moves_and_scores": 5 * len(records), "node_count_differences": 0,
            "reference_sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def speed(rounds_wanted: int = 3) -> dict:
    """Alternate which engine goes first. Keep the UCI process alive.

    Elapsed wall time includes the native engine's UCI round trip. Neither
    engine sees the clock. A round measures totals over the very same roots.
    """
    roots = positions()
    boards = [chess.Board(roots[i]) for i in range(0, 300, 20)]
    nodes = 20_000
    limit = chess.engine.Limit(nodes=nodes)
    rounds = []
    loads = [os.getloadavg()]
    engine = chess.engine.SimpleEngine.popen_uci(BINARY)
    try:
        engine.play(boards[0], limit)
        searcher = Searcher()
        searcher.search(boards[0], nodes=nodes)
        for r in range(rounds_wanted):
            elapsed = {"cpp": 0.0, "python": 0.0}
            counts = {"cpp": 0, "python": 0}
            for i, board in enumerate(boards):
                pair = ("cpp", "python") if (i + r) % 2 else ("python", "cpp")
                for name in pair:
                    start = time.perf_counter()
                    if name == "cpp":
                        result = engine.play(board, limit, info=chess.engine.INFO_BASIC)
                        used = result.info["nodes"]
                        cpp_move = result.move
                    else:
                        ref = searcher.search(board, nodes=nodes)
                        used = ref.nodes
                    elapsed[name] += time.perf_counter() - start
                    counts[name] += used
                if cpp_move != ref.move:
                    raise ValueError(f"speed run move mismatch at {board.fen()}")
            nps = {k: round(counts[k] / elapsed[k]) for k in counts}
            rounds.append({**nps, "ratio": nps["cpp"] / nps["python"]})
            loads.append(os.getloadavg())
    finally:
        engine.quit()
    ratios = [r["ratio"] for r in rounds]
    ratio = statistics.median(ratios)
    spread = (max(ratios) - min(ratios)) / ratio
    return {"nodes": nodes, "positions": len(boards), "seed": SEED, "logical_cpus": os.cpu_count(),
            "load_1_5_15": loads, "nps_rounds": rounds, "median_ratio": ratio,
            "min_ratio": min(ratios), "max_ratio": max(ratios), "relative_spread": spread,
            "provisional": spread > 0.15,
            "compiled_nodes_for_5000": round(5000 * ratio)}


def paired(scores: list[float]) -> dict:
    """Use 128 opening means, matching the paired t interval of #49.

    When every pair splits identically there is no sample variance. Substitute
    Hoeffding's two-sided bound for bounded independent opening scores instead
    of claiming exact knowledge. Open Elo endpoints are null in JSON.
    """
    if len(scores) != 128:
        raise ValueError("expected the full 128-opening suite")
    mean, sd = statistics.mean(scores), statistics.stdev(scores)
    half = 1.97882 * sd / math.sqrt(128) if sd else math.sqrt(math.log(40) / (2 * 128))

    def elo(p):
        return round(400 * math.log10(p / (1 - p)), 1) if 0 < p < 1 else None

    return {"openings": len(scores), "method": "t (127 df)" if sd else "Hoeffding",
            "elo": elo(mean), "low": elo(mean - half), "high": elo(mean + half)}


def match(cpp_nodes: int, py_nodes: int, workers: int) -> dict:
    result = play_match(f"uci:{BINARY}@nodes={cpp_nodes}", f"engine:nodes={py_nodes}",
                        games=256, workers=workers, seed=0)
    if any(g.offender is not None for g in result.games):
        raise RuntimeError("forfeit in a measured game")
    pairs = []
    for first, second in zip(result.games[::2], result.games[1::2], strict=True):
        if first.opening != second.opening or first.white != second.black:
            raise RuntimeError("inconsistent opening or colours")
        pairs.append((first.score_for(result.a) + second.score_for(result.a)) / 2)
    # The same opening is played with colours swapped; two identical engines
    # must produce the very same move list in both games.
    identical = sum(first.moves == second.moves
                    for first, second in zip(result.games[::2], result.games[1::2], strict=True))
    return {**match_summary(result), "opening_pairs": len(pairs), "pairs_identical_moves": identical,
            "paired_95": paired(pairs), "opening_scores": pairs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=["reference", "parity", "speed", "equal-5k", "equal-20k", "scaled"])
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--rounds", type=int, default=3, help="interleaved speed rounds")
    parser.add_argument("--reference", type=Path, default=Path("core/reference.jsonl"))
    parser.add_argument("--out", type=Path, default=Path("results/core-baseline-v1"))
    args = parser.parse_args()
    if args.check == "reference":
        python_results(args.workers, args.reference)
        return
    args.out.mkdir(parents=True, exist_ok=True)
    if args.check == "parity":
        report = parity(args.reference)
    elif args.check == "speed":
        report = speed(args.rounds)
    elif args.check == "scaled":
        measurement = json.loads((args.out / "speed.json").read_text())
        report = match(measurement["compiled_nodes_for_5000"], 5000, args.workers)
        # The node budget is only as good as the speed ratio it was built on.
        report["provisional"] = measurement["provisional"]
        report["ratio_used"] = measurement["median_ratio"]
        report["load_when_ratio_measured"] = measurement["load_1_5_15"][0]
    else:
        nodes = 5000 if args.check == "equal-5k" else 20000
        report = match(nodes, nodes, args.workers)
    output = json.dumps(report, indent=2, allow_nan=False)
    (args.out / f"{args.check}.json").write_text(output + "\n")
    print(output)


if __name__ == "__main__":
    main()

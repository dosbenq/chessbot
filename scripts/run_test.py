"""Screen a candidate against a reference one colour-reversed opening at a time.

    uv run python scripts/run_test.py --a greedy --b random --nodes 5000 --elo0 0 --elo1 20 --seed 1234

The interval targets the mean over this fixed opening set. For reproducibility
use deterministic players. The node budget applies to engine and UCI specs.
Greedy and random have no search budget. Both colours can run concurrently.
Each directional test defaults to 2.5% error. With larger error rates a
screening verdict may precede exclusion by the two-sided 95% interval.

--seed is required. It fixes the order in which openings are played, and the
error guarantees assume that order is random and independent of the players.
Choose a fresh seed for each experiment, before running, and never re-roll it
after seeing a result. The seed is recorded in the experiment log.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing
import subprocess
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from contextlib import nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from chessbot.arena.match import DEFAULT_MAX_PLIES, GameTask, _run_task
from chessbot.arena.openings_large import get_openings, select_openings
from chessbot.arena.references import EngineStartError
from chessbot.arena.sequential import SequentialTest
from chessbot.arena.spec import build_player

LOG = ROOT / "chessbot" / "arena" / "data" / "experiments.jsonl"


def with_budget(spec: str, nodes: int) -> str:
    """Apply one explicit budget to both engines. Never override a conflicting limit."""
    if spec == "engine" or spec.startswith("engine:"):
        if spec not in ("engine", f"engine:nodes={nodes}"):
            raise ValueError("use engine or engine:nodes=N matching --nodes")
        return f"engine:nodes={nodes}"
    if spec.startswith("uci:"):
        limits = [x for x in spec.split("@")[1:] if x.startswith(("depth=", "nodes="))]
        if not limits:
            return f"{spec}@nodes={nodes}"
        if limits != [f"nodes={nodes}"]:
            raise ValueError("UCI limits must match --nodes and omit @depth")
    return spec


def screen(a: str, b: str, *, nodes: int, elo0: float, elo1: float, alpha: float,
           beta: float, max_pairs: int, seed: int, workers: int, max_plies: int) -> dict:
    if min(workers, nodes, max_plies, max_pairs) < 1:
        raise ValueError("workers, nodes, max-plies and max-pairs must be positive")
    a, b = with_budget(a, nodes), with_budget(b, nodes)
    # The arena's UCI names omit local paths. A and B may name the same player.
    names = [build_player(spec).name for spec in (a, b)]
    population = get_openings()
    ids = {line: i for i, line in enumerate(population)}
    openings = select_openings(max_pairs, seed)
    test = SequentialTest(elo0, elo1, alpha, beta, max_pairs, len(population))
    wins = draws = losses = 0
    forfeits = {"a": Counter(), "b": Counter()}
    trace = hashlib.sha256()

    # Keep the two workers alive across pairs. Do not submit a later opening
    # before the stopping decision, even if more workers are available.
    pool = (ProcessPoolExecutor(2, mp_context=multiprocessing.get_context("spawn"))
            if workers > 1 else nullcontext())
    with pool as executor:
        for opening in openings:
            # Stable identity keeps the random player's per-game seed independent
            # of the draw order, as required by the finite-population model.
            tasks = [GameTask(w, k, ids[opening], opening, max_plies) for w, k in ((a, b), (b, a))]
            games = executor.map(_run_task, tasks) if executor else map(_run_task, tasks)
            points = 0.0
            for index, game in enumerate(games):
                if game.offender is not None:
                    # A failure during play loses the game. Attribute the loss by
                    # seat even when both players have the same display name.
                    a_lost = (game.result == "0-1") == (index == 0)
                    forfeits["a" if a_lost else "b"][game.termination] += 1
                # Read the seat, not the name, so self-play remains meaningful.
                if game.result == "1/2-1/2":
                    draws += 1
                    points += 0.5
                elif (game.result == "1-0") == (index == 0):
                    wins += 1
                    points += 1
                else:
                    losses += 1
                record = [game.opening_index, game.moves, game.result, game.termination]
                trace.update(json.dumps(record, separators=(",", ":")).encode())
            verdict = test.update(points / 2)
            if verdict != "continue":
                break

    low, high = test.interval()
    return {
        "a": names[0], "b": names[1], "nodes": nodes, "seed": seed, "max_plies": max_plies,
        "elo0": elo0, "elo1": elo1, "alpha": alpha, "beta": beta, "max_pairs": max_pairs,
        "population": len(population), "pairs": test.pairs, "wins": wins, "draws": draws,
        "losses": losses, "verdict": verdict, "score": test.mean_score,
        "elo_a_minus_b": test.elo_estimate, "confidence_sequence_95": [low, high],
        "forfeits": forfeits, "games_sha256": trace.hexdigest(),
    }


def append_record(report: dict, path: Path, workers: int, commit: str) -> None:
    row = json.dumps({"commit": commit, "workers": workers, **report}, allow_nan=False, sort_keys=True)
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(row + "\n")


def describe(report: dict) -> str:
    elo = report["elo_a_minus_b"]
    point = f"{elo:+.1f}" if elo is not None else "unbounded (sweep)"
    low, high = report["confidence_sequence_95"]
    left = f"[{low:+.1f}" if low is not None else "(-inf"
    right = f"{high:+.1f}]" if high is not None else "+inf)"
    if report["pairs"] == report["population"] and elo is None:
        interval = "census sweep " + ("(+inf)" if report["score"] else "(-inf)")
    else:
        interval = f"{left}, {right}"
    return (
        f"{report['a']} vs {report['b']} after {report['pairs']} opening pairs\n"
        f"W/D/L {report['wins']}/{report['draws']}/{report['losses']}  Verdict {report['verdict']}\n"
        f"Relative Elo (A minus B) {point}  95% confidence sequence {interval}\n"
        f"Forfeits {json.dumps(report['forfeits'], sort_keys=True)}\n"
        f"Game digest {report['games_sha256']}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--a", required=True)
    parser.add_argument("--b", required=True)
    parser.add_argument("--nodes", type=int, required=True)
    parser.add_argument("--elo0", type=float, default=0.0)
    parser.add_argument("--elo1", type=float, required=True)
    parser.add_argument("--alpha", type=float, default=0.025)
    parser.add_argument("--beta", type=float, default=0.025)
    parser.add_argument("--max-pairs", type=int, default=5000)
    parser.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES)
    parser.add_argument("--seed", type=int, default=None,
                        help="opening-order seed: choose a fresh one per experiment, before running, "
                             "and never re-roll after seeing a result (it is recorded in the log)")
    parser.add_argument("--workers", type=int, default=1, help="at most two concurrent games per pair")
    parser.add_argument("--log", type=Path, default=LOG, help="append-only JSONL experiment log")
    args = vars(parser.parse_args())
    if args["seed"] is None:
        parser.error("--seed is required: choose a fresh seed for each experiment, before running, "
                     "and never re-roll it after seeing a result.")
    path = args.pop("log")
    try:
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        report = screen(**args)
        append_record(report, path, args["workers"], commit)
    except (ValueError, RuntimeError, OSError, EngineStartError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
    print(describe(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

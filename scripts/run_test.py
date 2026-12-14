"""Screen a candidate against a reference one colour-reversed opening at a time.

    uv run python scripts/run_test.py --a greedy --b random --nodes 5000 --elo0 0 --elo1 20 --seed 1234

The interval targets the mean over this fixed opening set. For reproducibility
use deterministic players. The node budget applies to engine and UCI specs.
Greedy and random have no search budget. Both colours can run concurrently.
Each directional test defaults to 2.5% error. With larger error rates a
screening verdict may precede exclusion by the two-sided 95% interval.

Budgets. --nodes gives both players the same node budget. --nodes-a and --nodes-b
set them separately (an equal-time match between engines of different speed);
a spec that carries its own conflicting @nodes= is still refused. Both budgets
are recorded in the log row of such a run.

--fixed-pairs N plays exactly N opening pairs with no early stop (N up to the
number of openings left) and reports W/D/L, the Elo estimate and two 95% intervals
over opening pairs: the fixed-sample interval (arena.elo.paired_elo_difference,
the headline for a length declared in advance) and the anytime-valid one
(arena.sequential.fixed_pair_interval, about 1.5 times wider). --exclude-log FILE
(repeatable) skips the openings that the runs recorded in FILE played, so a
confirmation uses fresh openings. Without these flags nothing differs from
earlier versions.

--seed is required. It fixes the order in which openings are played, and the
error guarantees assume that order is random and independent of the players.
Choose a fresh seed for each experiment, before running, and never re-roll it
after seeing a result. The seed is recorded in the experiment log.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import multiprocessing
import subprocess
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from contextlib import nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from chessbot.arena.elo import paired_elo_difference
from chessbot.arena.match import DEFAULT_MAX_PLIES, GameTask, _run_task
from chessbot.arena.openings_large import get_openings, select_openings
from chessbot.arena.references import EngineStartError
from chessbot.arena.sequential import SequentialTest, fixed_pair_interval
from chessbot.arena.spec import build_player

LOG = ROOT / "chessbot" / "arena" / "data" / "experiments.jsonl"


def with_budget(spec: str, nodes: int) -> str:
    """Apply one explicit budget to both engines. Never override a conflicting limit."""
    if spec == "engine" or spec.startswith("engine:"):
        if spec not in ("engine", f"engine:nodes={nodes}"):
            raise ValueError(
                "use engine or engine:nodes=N matching the player's node budget "
                "(--nodes, --nodes-a or --nodes-b)"
            )
        return f"engine:nodes={nodes}"
    if spec.startswith("uci:"):
        limits = [x for x in spec.split("@")[1:] if x.startswith(("depth=", "nodes="))]
        if not limits:
            return f"{spec}@nodes={nodes}"
        if limits != [f"nodes={nodes}"]:
            raise ValueError("UCI limits must match the player's node budget (--nodes, --nodes-a or --nodes-b) and omit @depth")
    return spec


# The Elo settings that tune the bets of the anytime-valid interval of a fixed-length run.
# They are not hypotheses (nothing is tested) and are not recorded as such; the interval is
# valid for any settings fixed in advance, and these are fixed_pair_interval's defaults.
FIXED_ELO0, FIXED_ELO1 = 0.0, 20.0


def _score_to_elo(score: float) -> float | None:
    """Elo of a mean score, None at 0 or 1 (the same arithmetic the sequential test reports)."""
    if 0.0 < score < 1.0:
        return 400.0 * (math.log10(score) - math.log10(1.0 - score))
    return None


def fixed_length_intervals(pair_scores: list[float], pool_size: int, wins: int, draws: int,
                           losses: int) -> dict:
    """Both 95% intervals for a run of fixed length, from the pair scores in sampling order.

    ``fixed_sample_pair_interval_95`` is ``paired_elo_difference`` (chessbot/arena/elo.py): each
    opening pair is one observation, valid because the length was declared before play.
    ``anytime_valid_interval_95`` is ``fixed_pair_interval`` (chessbot/arena/sequential.py): valid
    however early a test stops, so wider. A sweep leaves the unmeasured end open (None).
    """
    mean = sum(pair_scores) / len(pair_scores)
    fixed = paired_elo_difference(pair_scores, wins, draws, losses)
    return {
        "score": mean,
        "elo_a_minus_b": _score_to_elo(mean),
        "fixed_sample_pair_interval_95": [fixed.low, fixed.high],
        "anytime_valid_interval_95": list(fixed_pair_interval(
            pair_scores, pool_size, 0.95, elo0=FIXED_ELO0, elo1=FIXED_ELO1)),
    }


def opening_ids_from_log(path: Path, ids: dict) -> set[int]:
    """Ids (indices into the 5,120-opening set) of the openings the runs in ``path`` played.

    A row with ``opening_ids`` lists them. A row without (every row written before openings
    could be excluded) is rebuilt exactly from ``seed``, ``pairs`` and ``population``: the
    runner played the first ``pairs`` openings of ``select_openings(population, seed)``.
    Anything else is refused.
    """
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"cannot read --exclude-log {path}: {exc}") from exc
    used: set[int] = set()
    rows = 0
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        where = f"--exclude-log {path} line {number}"
        try:
            row = json.loads(line)
        except ValueError as exc:
            raise ValueError(f"{where} is not JSON: {exc}") from exc
        if not isinstance(row, dict):
            raise ValueError(f"{where} is not a run record")
        rows += 1
        if "opening_ids" in row:
            found = row["opening_ids"]
            if (not isinstance(found, list) or not found
                    or not all(type(x) is int and 0 <= x < len(ids) for x in found)):
                raise ValueError(f"{where} has a malformed opening_ids")
            used.update(found)
            continue
        seed, pairs, population = (row.get(k) for k in ("seed", "pairs", "population"))
        if not all(type(x) is int for x in (seed, pairs, population)):
            raise ValueError(f"{where} records neither opening_ids nor seed, pairs and population, "
                             "so its openings cannot be reconstructed")
        if population != len(ids):
            raise ValueError(f"{where} was played on a pool of {population} openings, not {len(ids)}")
        if not 0 <= pairs <= population:
            raise ValueError(f"{where} has an impossible pair count {pairs}")
        if pairs:
            used.update(ids[o] for o in select_openings(population, seed)[:pairs])
    if not rows:
        raise ValueError(f"--exclude-log {path} holds no run records")
    return used


def screen(a: str, b: str, *, nodes: int | None = None, elo0: float = FIXED_ELO0,
           elo1: float = FIXED_ELO1, alpha: float = 0.025, beta: float = 0.025,
           max_pairs: int = 5000, seed: int, workers: int, max_plies: int,
           nodes_a: int | None = None, nodes_b: int | None = None,
           fixed_pairs: int | None = None, exclude: set[int] | None = None) -> dict:
    """Play one screen; the report of a default call is what it always was.

    ``nodes_a``/``nodes_b`` override ``nodes`` for one player. ``fixed_pairs`` plays exactly
    that many pairs with no early stop. ``exclude`` is a set of opening ids not to play.
    Using any of the three adds fields to the report (both budgets, the mode, the openings).
    """
    extended = (nodes_a is not None or nodes_b is not None or fixed_pairs is not None
                or exclude is not None)
    budget_a = nodes if nodes_a is None else nodes_a
    budget_b = nodes if nodes_b is None else nodes_b
    if budget_a is None or budget_b is None:
        raise ValueError("give --nodes, or both --nodes-a and --nodes-b")
    fixed = fixed_pairs is not None
    if fixed:
        max_pairs = fixed_pairs
    if min(workers, budget_a, budget_b, max_plies, max_pairs) < 1:
        raise ValueError("workers, nodes, max-plies and max-pairs must be positive")
    if fixed and max_pairs > len(get_openings()):  # refuse before any game
        raise ValueError(f"--fixed-pairs {max_pairs} is more than the {len(get_openings())} openings there are")
    a, b = with_budget(a, budget_a), with_budget(b, budget_b)
    # The arena's UCI names omit local paths. A and B may name the same player.
    names = [build_player(spec).name for spec in (a, b)]
    population = get_openings()
    ids = {line: i for i, line in enumerate(population)}
    if exclude is None:
        openings = select_openings(max_pairs, seed)
        pool_size = len(population)
    else:
        remaining = [o for o in select_openings(len(population), seed) if ids[o] not in exclude]
        if len(remaining) < max_pairs:
            raise ValueError(f"{max_pairs} pairs requested but only {len(remaining)} openings are "
                             f"left after excluding {len(population) - len(remaining)}")
        openings, pool_size = remaining[:max_pairs], len(remaining)
    # The unplayed openings are a uniform random sample of the pool that is left.
    test = None if fixed else SequentialTest(elo0, elo1, alpha, beta, max_pairs, pool_size)
    pair_scores: list[float] = []  # A's mean score on each pair played, in play order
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
            pair_scores.append(points / 2)
            if not fixed and test.update(points / 2) != "continue":
                break

    if fixed:
        both = fixed_length_intervals(pair_scores, pool_size, wins, draws, losses)
        pairs, verdict, score, elo = len(pair_scores), "fixed", both["score"], both["elo_a_minus_b"]
        interval = both["anytime_valid_interval_95"]  # what confidence_sequence_95 always held
    else:
        low, high = test.interval()
        pairs, verdict, score, elo, interval = test.pairs, test.verdict, test.mean_score, test.elo_estimate, [low, high]
    report = {
        "a": names[0], "b": names[1], "nodes": budget_a, "seed": seed, "max_plies": max_plies,
        "elo0": elo0, "elo1": elo1, "alpha": alpha, "beta": beta, "max_pairs": max_pairs,
        "population": pool_size, "pairs": pairs, "wins": wins, "draws": draws,
        "losses": losses, "verdict": verdict, "score": score,
        "elo_a_minus_b": elo, "confidence_sequence_95": interval,
        "forfeits": forfeits, "games_sha256": trace.hexdigest(),
        # One value per opening pair played, aligned with the openings in play order (the
        # first ``pairs`` of select_openings(...), or ``opening_ids`` when present), so a
        # pair-based interval can be recomputed from the record. Old rows lack this key.
        "pair_scores": pair_scores,
    }
    if not extended:
        return report
    # Extended rows also name both budgets, the mode and the exact openings played, so a
    # later --exclude-log can skip them. "nodes" stays only when the budgets are equal.
    report.update(nodes_a=budget_a, nodes_b=budget_b, mode="fixed" if fixed else "sequential",
                  opening_ids=[ids[o] for o in openings[:pairs]])
    if budget_a != budget_b:
        del report["nodes"]
    if fixed:
        report.update(fixed_pairs=fixed_pairs, elo0=None, elo1=None, alpha=None, beta=None,
                      fixed_sample_pair_interval_95=both["fixed_sample_pair_interval_95"],
                      anytime_valid_interval_95=both["anytime_valid_interval_95"])
    if exclude is not None:
        report["excluded_openings"] = len(exclude)
    return report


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
    if report.get("mode") == "fixed":
        def bounds(pair) -> str:  # open ends are None
            lo, hi = pair
            return (f"[{lo:+.1f}" if lo is not None else "(-inf") + ", " + (f"{hi:+.1f}]" if hi is not None else "+inf)")
        anytime = interval if interval.startswith("census") else bounds(report["anytime_valid_interval_95"])
        return (
            f"{report['a']} vs {report['b']} after {report['pairs']} opening pairs (fixed length, no early stop)\n"
            f"Nodes A {report['nodes_a']}, B {report['nodes_b']}\n"
            f"W/D/L {report['wins']}/{report['draws']}/{report['losses']}\n"
            f"Relative Elo (A minus B) {point}\n"
            f"95% fixed-sample interval over opening pairs {bounds(report['fixed_sample_pair_interval_95'])}"
            f"  (headline for a length fixed in advance; elo.paired_elo_difference)\n"
            f"95% anytime-valid confidence sequence {anytime}"
            f"  (valid at any stopping time, so wider; sequential.fixed_pair_interval)\n"
            f"Forfeits {json.dumps(report['forfeits'], sort_keys=True)}\n"
            f"Game digest {report['games_sha256']}"
        )
    if "mode" in report:  # a run that used --nodes-a/--nodes-b or --exclude-log
        return (
            f"{report['a']} vs {report['b']} after {report['pairs']} opening pairs\n"
            f"Nodes A {report['nodes_a']}, B {report['nodes_b']}\n"
            f"W/D/L {report['wins']}/{report['draws']}/{report['losses']}  Verdict {report['verdict']}\n"
            f"Relative Elo (A minus B) {point}  95% confidence sequence {interval}\n"
            f"Forfeits {json.dumps(report['forfeits'], sort_keys=True)}\n"
            f"Game digest {report['games_sha256']}"
        )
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
    parser.add_argument("--nodes", type=int, default=None,
                        help="node budget of both players (required unless --nodes-a and --nodes-b are both given)")
    parser.add_argument("--nodes-a", type=int, default=None, help="node budget of A (default: --nodes)")
    parser.add_argument("--nodes-b", type=int, default=None, help="node budget of B (default: --nodes)")
    parser.add_argument("--elo0", type=float, default=None, help="default 0; not used with --fixed-pairs")
    parser.add_argument("--elo1", type=float, default=None, help="required, except with --fixed-pairs")
    parser.add_argument("--alpha", type=float, default=None, help="default 0.025; not used with --fixed-pairs")
    parser.add_argument("--beta", type=float, default=None, help="default 0.025; not used with --fixed-pairs")
    parser.add_argument("--max-pairs", type=int, default=None, help="default 5000; not used with --fixed-pairs")
    parser.add_argument("--fixed-pairs", type=int, default=None, metavar="N",
                        help="play exactly N opening pairs with no early stop; report W/D/L, Elo and the "
                             "95%% interval over opening pairs")
    parser.add_argument("--exclude-log", type=Path, action="append", default=None, metavar="FILE",
                        help="skip the openings the runs recorded in this experiment log played (repeatable)")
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
    logs = args.pop("exclude_log")
    if args["fixed_pairs"] is None:
        if args["elo1"] is None:
            parser.error("the following arguments are required: --elo1 (except with --fixed-pairs)")
        for name, default in (("elo0", 0.0), ("alpha", 0.025), ("beta", 0.025), ("max_pairs", 5000)):
            if args[name] is None:
                args[name] = default
    else:
        unused = [f"--{n.replace('_', '-')}" for n in ("elo0", "elo1", "alpha", "beta", "max_pairs")
                  if args[n] is not None]
        if unused:
            parser.error(f"{', '.join(unused)} cannot be combined with --fixed-pairs: a fixed-length "
                         "run has no hypotheses, error rates or early stop")
        for name in ("elo0", "elo1", "alpha", "beta", "max_pairs"):
            del args[name]
    if args["nodes"] is None and (args["nodes_a"] is None or args["nodes_b"] is None):
        parser.error("give --nodes (both players) or both --nodes-a and --nodes-b")
    try:
        if logs is not None:
            ids = {line: i for i, line in enumerate(get_openings())}
            args["exclude"] = set().union(*(opening_ids_from_log(f, ids) for f in logs))
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        report = screen(**args)
        append_record(report, path, args["workers"], commit)
    except (ValueError, RuntimeError, OSError, EngineStartError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
    print(describe(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

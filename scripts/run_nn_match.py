"""Experiment #4: does the neural evaluation beat the hand-written one at equal thinking time?

Needs the engine (#1 / PR #23) and the network (#33 / PR #36) in one working tree.
One command per step; summaries go to results/nn-v1/, game records (PGN, git-ignored) to --out.

    uv run python scripts/run_nn_match.py speed                       # nodes/second of both, interleaved
    uv run python scripts/run_nn_match.py sanity --workers 4          # legality, determinism, vs greedy/random
    uv run python scripts/run_nn_match.py match decide --n 5000  --nn-nodes M --workers 6
    uv run python scripts/run_nn_match.py match decide --n 20000 --nn-nodes M --workers 6
    uv run python scripts/run_nn_match.py match equal-nodes --n 20000 --workers 6
    uv run python scripts/run_nn_match.py match equal-depth --depth 4 --workers 6
    uv run python scripts/run_nn_match.py match pessimistic --n 20000 --nn-nodes M_LOW --workers 6
    uv run python scripts/run_nn_match.py report                      # merge parts into summary.json / summary.md

``M`` is ``round(N * nps_neural / nps_baseline)`` from the speed step (``speed`` prints it).
The arena accepts zero-argument factories only if they pickle, so players are built by the
module-level ``make_engine`` through ``functools.partial``. Limits are node or depth counts only.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import random
import statistics
import subprocess
import sys
import time
from collections import Counter
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402

from chessbot.arena.elo import score_to_elo  # noqa: E402
from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    count_forfeits,
    play_match,
    tally,
    write_pgn,
)

RESULTS = Path("results/nn-v1")
SEED_POSITIONS = 12345


def make_engine(kind: str, name: str, nodes: int | None = None, depth: int | None = None):
    """Build one player. ``kind`` is ``"hce"`` (hand-written evaluation) or ``"nn"`` (network)."""
    from chessbot.engine import EnginePlayer

    if kind == "hce":
        return EnginePlayer(depth=depth, nodes=nodes, name=name)
    from chessbot.nn.infer import NetworkEvaluator

    player = EnginePlayer(depth=depth, nodes=nodes, name=name, evaluate=NetworkEvaluator())
    # Guard: the search must really call the network, not the default evaluation.
    assert isinstance(player._searcher.evaluate, NetworkEvaluator), "neural player is not using the network"
    return player


def limit_label(nodes: int | None, depth: int | None) -> str:
    return f"d{depth}" if depth is not None else f"n{nodes}"


def hce(nodes=None, depth=None):
    return partial(make_engine, "hce", f"hce-{limit_label(nodes, depth)}", nodes, depth)


def nn(nodes=None, depth=None):
    return partial(make_engine, "nn", f"nn-{limit_label(nodes, depth)}", nodes, depth)


# --------------------------------------------------------------------------- intervals


def t_quantile_975(df: int) -> float:
    """97.5% point of Student's t (Cornish-Fisher series; error below 1e-4 for df >= 30)."""
    z = 1.959963984540054
    return (
        z
        + (z**3 + z) / (4 * df)
        + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df**2)
        + (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / (384 * df**3)
    )


def per_opening_scores(games, name: str) -> list[float]:
    """One score per opening: the mean of the two colour-reversed games of ``name``."""
    by_opening: dict[int, list[float]] = {}
    for g in games:
        by_opening.setdefault(g.opening_index, []).append(g.score_for(name))
    return [sum(v) / len(v) for _, v in sorted(by_opening.items())]


def paired_interval(scores: list[float]) -> dict:
    """t-interval on the mean of per-opening scores, converted to Elo."""
    n = len(scores)
    mean = sum(scores) / n
    sd = statistics.stdev(scores)
    half = t_quantile_975(n - 1) * sd / math.sqrt(n)
    return {
        "openings": n,
        "mean_score": round(mean, 5),
        "sd": round(sd, 5),
        "score_low": round(mean - half, 5),
        "score_high": round(mean + half, 5),
        "elo": round(score_to_elo(mean), 1),
        "low": round(score_to_elo(max(0.0, mean - half)), 1),
        "high": round(score_to_elo(min(1.0, mean + half)), 1),
    }


# --------------------------------------------------------------------------- matches


def describe(match, a: str, b: str) -> dict:
    games = match.games
    w, d, l = tally(games, a)
    arena = match.elo().to_dict()
    scores = per_opening_scores(games, a)
    paired = paired_interval(scores)
    widest_low = min(arena["low"], paired["low"])
    widest_high = max(arena["high"], paired["high"])
    plies = [len(g.moves) for g in games]
    lost = [g for g in games if g.score_for(a) == 0.0]
    won = [g for g in games if g.score_for(a) == 1.0]
    a_white = [g for g in games if g.white == a]
    a_black = [g for g in games if g.black == a]
    return {
        "a": a,
        "b": b,
        "games": len(games),
        "a_wins": w,
        "draws": d,
        "a_losses": l,
        "score_a": round((w + 0.5 * d) / len(games), 4),
        "arena_elo": arena,
        "paired": paired,
        "wider_interval": {"low": widest_low, "high": widest_high},
        "forfeits": {n: count_forfeits(games, n) for n in (a, b)},
        "per_opening_scores_a": scores,
        "terminations": dict(sorted(Counter(g.termination for g in games).items())),
        "plies": {
            "mean": round(statistics.mean(plies), 1),
            "median": statistics.median(plies),
            "min": min(plies),
            "max": max(plies),
        },
        "a_as_white_score": round(sum(g.score_for(a) for g in a_white) / len(a_white), 4),
        "a_as_black_score": round(sum(g.score_for(a) for g in a_black) / len(a_black), 4),
        "a_losses_by_termination": dict(sorted(Counter(g.termination for g in lost).items())),
        "a_wins_by_termination": dict(sorted(Counter(g.termination for g in won).items())),
        "a_losses_mean_plies": round(statistics.mean(len(g.moves) for g in lost), 1) if lost else None,
        "a_wins_mean_plies": round(statistics.mean(len(g.moves) for g in won), 1) if won else None,
    }


COMPARISONS = {
    "decide": "equal thinking time: baseline N nodes, neural M = N x nps ratio nodes",
    "equal-nodes": "information only: both get N nodes",
    "equal-depth": "information only: both search --depth plies",
    "pessimistic": "equal thinking time with a pessimistic (lower) neural node budget",
}


def commits() -> dict:
    def rev(ref: str) -> str | None:
        r = subprocess.run(["git", "rev-parse", ref], capture_output=True, text=True)
        return r.stdout.strip() if r.returncode == 0 else None

    # The local working tree is a merge: first parent = network branch tip, second parent = engine branch tip.
    return {
        "network_commit (first parent of the local merge)": rev("HEAD^1"),
        "engine_commit (second parent of the local merge)": rev("HEAD^2"),
        "combined_local_tree_head": rev("HEAD"),
    }


def cmd_match(args) -> int:
    if args.kind in ("decide", "pessimistic"):
        if args.nn_nodes is None:
            sys.exit("--nn-nodes is required (the neural player's node budget M)")
        a, b = nn(nodes=args.nn_nodes), hce(nodes=args.n)
        tag = f"{args.kind}-n{args.n}-m{args.nn_nodes}"
        limits = {"baseline_nodes": args.n, "neural_nodes": args.nn_nodes}
    elif args.kind == "equal-nodes":
        a, b = nn(nodes=args.n), hce(nodes=args.n)
        tag = f"equal-nodes-n{args.n}"
        limits = {"baseline_nodes": args.n, "neural_nodes": args.n}
    else:
        a, b = nn(depth=args.depth), hce(depth=args.depth)
        tag = f"equal-depth-d{args.depth}"
        limits = {"baseline_depth": args.depth, "neural_depth": args.depth}
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    RESULTS.mkdir(parents=True, exist_ok=True)
    start = time.time()
    match = play_match(a, b, games=args.games, workers=args.workers, max_plies=args.max_plies, seed=args.seed)
    elapsed = time.time() - start
    write_pgn(match.games, out / f"{tag}.pgn")
    info = describe(match, match.a, match.b)
    info.update(
        {
            "comparison": args.kind,
            "tag": tag,
            "limits": limits,
            "command": "uv run python scripts/run_nn_match.py match " + " ".join(sys.argv[2:]),
            "seed": args.seed,
            "max_plies": args.max_plies,
            "workers": args.workers,
            "wall_seconds": round(elapsed),
            "load_average_at_end": [round(x, 2) for x in os.getloadavg()],
            "commits": commits(),
        }
    )
    (RESULTS / f"part-{tag}.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(render_row(info))
    return 0


def render_row(i: dict) -> str:
    p, e = i["paired"], i["arena_elo"]
    bad = sum(f["illegal_moves"] + f["exceptions"] for f in i["forfeits"].values())
    return (
        f"{i['a']} vs {i['b']}: +{i['a_wins']} ={i['draws']} -{i['a_losses']} of {i['games']}, "
        f"score {i['score_a'] * 100:.1f}%, arena Elo {e['elo']:+.0f} [{e['low']:+.0f}, {e['high']:+.0f}], "
        f"paired Elo {p['elo']:+.0f} [{p['low']:+.0f}, {p['high']:+.0f}], "
        f"illegal/exceptions {bad}, {i['wall_seconds']} s"
    )


# --------------------------------------------------------------------------- speed


def make_positions(count: int, seed: int) -> list[chess.Board]:
    """Seeded varied positions: random legal playouts of 4 to 90 plies, not game over, not in check."""
    rng = random.Random(seed)
    boards: list[chess.Board] = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(4, 90)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over() and not board.is_check():
            boards.append(board.copy(stack=False))
    return boards


def cmd_speed(args) -> int:
    from chessbot.engine import EnginePlayer
    from chessbot.nn.infer import NetworkEvaluator

    boards = make_positions(args.positions, SEED_POSITIONS)
    versions = {
        "hce": EnginePlayer(nodes=args.nodes, name="hce"),
        "nn": EnginePlayer(nodes=args.nodes, name="nn", evaluate=NetworkEvaluator()),
    }
    for p in versions.values():  # warm-up: imports, lazy weight loading
        p.choose_move(boards[0])

    def one_pass(key: str) -> tuple[int, float, float]:
        player = versions[key]
        nodes = 0
        cpu0, wall0 = time.process_time(), time.perf_counter()
        for b in boards:
            player.choose_move(b)
            nodes += player.last_nodes
        return nodes, time.process_time() - cpu0, time.perf_counter() - wall0

    rounds, loads = [], []
    for r in range(args.rounds):
        order = ("hce", "nn") if r % 2 == 0 else ("nn", "hce")  # alternate who goes first
        res = {k: one_pass(k) for k in order}
        loads.append(os.getloadavg()[0])
        rounds.append(
            {
                "hce_nps_cpu": res["hce"][0] / res["hce"][1],
                "nn_nps_cpu": res["nn"][0] / res["nn"][1],
                "hce_nps_wall": res["hce"][0] / res["hce"][2],
                "nn_nps_wall": res["nn"][0] / res["nn"][2],
                "hce_nodes": res["hce"][0],
                "nn_nodes": res["nn"][0],
            }
        )
        x = rounds[-1]
        print(
            f"round {r + 1}: hce {x['hce_nps_cpu']:.0f} nps, nn {x['nn_nps_cpu']:.0f} nps (cpu time), "
            f"ratio {x['nn_nps_cpu'] / x['hce_nps_cpu']:.4f}; load1 {loads[-1]:.1f}",
            flush=True,
        )
    ratios_cpu = [x["nn_nps_cpu"] / x["hce_nps_cpu"] for x in rounds]
    ratios_wall = [x["nn_nps_wall"] / x["hce_nps_wall"] for x in rounds]
    ratio = statistics.median(ratios_cpu)
    out = {
        "what": "nodes per second of the engine with the network evaluation vs the hand-written one",
        "positions": len(boards),
        "position_seed": SEED_POSITIONS,
        "node_budget_per_position": args.nodes,
        "rounds": args.rounds,
        "single_process": True,
        "timing": "process CPU time (primary; wall-clock ratio also recorded)",
        "per_round": [{k: round(v, 1) for k, v in x.items()} for x in rounds],
        "median_hce_nps_cpu": round(statistics.median(x["hce_nps_cpu"] for x in rounds)),
        "median_nn_nps_cpu": round(statistics.median(x["nn_nps_cpu"] for x in rounds)),
        "ratio_nn_over_hce_cpu": {
            "median": round(ratio, 4),
            "min": round(min(ratios_cpu), 4),
            "max": round(max(ratios_cpu), 4),
        },
        "ratio_nn_over_hce_wall": {
            "median": round(statistics.median(ratios_wall), 4),
            "min": round(min(ratios_wall), 4),
            "max": round(max(ratios_wall), 4),
        },
        "load_average_1min_per_round": [round(x, 1) for x in loads],
        "load_average_at_end_1_5_15": [round(x, 1) for x in os.getloadavg()],
        "cpu_count": os.cpu_count(),
        "machine": f"{platform.system()} {platform.machine()}, Python {platform.python_version()}",
        "idle_machine": False,
        "caveat": "Measured on a busy machine, interleaved; re-measure on an idle machine before treating as final.",
        "neural_nodes_for_equal_time": {str(n): round(n * ratio) for n in (5000, 20000)},
        "neural_nodes_pessimistic_minus20pct": {str(n): round(0.8 * n * ratio) for n in (5000, 20000)},
        "commits": commits(),
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "part-speed.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    keys = ("median_hce_nps_cpu", "median_nn_nps_cpu", "ratio_nn_over_hce_cpu", "ratio_nn_over_hce_wall",
            "neural_nodes_for_equal_time", "neural_nodes_pessimistic_minus20pct")
    print(json.dumps({k: out[k] for k in keys}, indent=2))
    return 0


# --------------------------------------------------------------------------- sanity


def cmd_sanity(args) -> int:
    from chessbot.engine import EnginePlayer
    from chessbot.nn.infer import NetworkEvaluator

    report: dict = {}
    m1 = play_match(nn(nodes=args.nodes), hce(nodes=args.nodes), games=8, workers=args.workers, seed=0)
    m2 = play_match(nn(nodes=args.nodes), hce(nodes=args.nodes), games=8, workers=args.workers, seed=0)
    report["both_complete_games"] = {
        "games": len(m1.games),
        "illegal_moves_and_exceptions": sum(
            sum(count_forfeits(m1.games, n).values()) for n in (m1.a, m1.b)
        ),
        "terminations": dict(Counter(g.termination for g in m1.games)),
    }
    report["same_match_twice_identical_games"] = [g.moves for g in m1.games] == [g.moves for g in m2.games]
    refs = {}
    for spec in ("greedy", "random"):
        mm = play_match(nn(nodes=args.nodes), spec, games=args.ref_games, workers=args.workers, seed=0)
        w, d, l = mm.record()
        refs[spec] = {"w": w, "d": d, "l": l, "elo": mm.elo().to_dict(), "forfeits": count_forfeits(mm.games, mm.a)}
    report["neural_vs_references"] = refs
    boards = make_positions(40, 777)
    a = EnginePlayer(nodes=args.nodes, evaluate=NetworkEvaluator())
    b = EnginePlayer(nodes=args.nodes)
    differ = sum(a.choose_move(x) != b.choose_move(x) for x in boards)
    report["positions_where_players_choose_different_moves"] = f"{differ} of {len(boards)}"
    report["nodes_per_move"] = args.nodes
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "part-sanity.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


# --------------------------------------------------------------------------- report


def verdict(parts: dict) -> str:
    d20 = next((p for t, p in parts.items() if t.startswith("decide-n20000-")), None)
    d5 = next((p for t, p in parts.items() if t.startswith("decide-n5000-")), None)
    if d20 is None:
        return "incomplete: the N = 20000 equal-time comparison was not run"
    low, high = d20["wider_interval"]["low"], d20["wider_interval"]["high"]
    if high < 0:
        return "does not ship: weaker"
    if low <= 0:
        return "does not ship: no measurable change"
    if d5 is None:
        return "incomplete: N = 20000 interval is above zero but the N = 5000 comparison was not run"
    if d5["wider_interval"]["high"] < 0:
        return "does not ship: the N = 5000 result contradicts the N = 20000 win"
    return "ships"


def cmd_report(args) -> int:
    parts = {}
    for f in sorted(RESULTS.glob("part-*.json")):
        parts[f.stem[len("part-"):]] = json.loads(f.read_text(encoding="utf-8"))
    speed = parts.pop("speed", None)
    sanity = parts.pop("sanity", None)
    summary = {
        "note": "Ratings are relative to this repository's own baseline (hand-written evaluation), not absolute.",
        "verdict": verdict(parts),
        "ship_rule": "N=20000 equal-time interval (the wider of arena and paired) entirely above 0, "
        "and the N=5000 result does not contradict it",
        "speed": speed,
        "sanity": sanity,
        "comparisons": parts,
    }
    (RESULTS / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    text = markdown(summary)
    (RESULTS / "summary.md").write_text(text, encoding="utf-8")
    print(text)
    return 0


def markdown(s: dict) -> str:
    L = [
        "# Neural evaluation vs hand-written evaluation (issue #4)",
        "",
        f"**Verdict: {s['verdict']}.**",
        "",
        "Ratings are relative to this repository's own baseline, not absolute. Elo is for the neural player "
        "over the baseline; the ship rule uses the wider of the two 95% intervals.",
        "",
    ]
    sp = s.get("speed")
    if sp:
        r = sp["ratio_nn_over_hce_cpu"]
        L += [
            "## Speed",
            "",
            f"{sp['positions']} seeded positions, {sp['node_budget_per_position']} nodes each, single process, "
            f"{sp['rounds']} interleaved rounds, CPU time. Hand-written: {sp['median_hce_nps_cpu']} nodes/s (median); "
            f"network: {sp['median_nn_nps_cpu']} nodes/s. Ratio network/hand-written: median {r['median']}, "
            f"range {r['min']} to {r['max']} (wall-clock ratio median {sp['ratio_nn_over_hce_wall']['median']}). "
            f"Load average (1 min) per round: {sp['load_average_1min_per_round']}; machine NOT idle. "
            "Re-measure on an idle machine before treating this as final.",
            "",
        ]
    L += [
        "## Comparisons (neural player first)",
        "",
        "| Comparison | W/D/L | Score | Arena Elo [95%] | Paired Elo [95%] | Illegal/exc. |",
        "|---|---|---|---|---|---|",
    ]
    for tag, p in s["comparisons"].items():
        e, q = p["arena_elo"], p["paired"]
        bad = sum(f["illegal_moves"] + f["exceptions"] for f in p["forfeits"].values())
        L.append(
            f"| {tag} | {p['a_wins']}/{p['draws']}/{p['a_losses']} | {p['score_a'] * 100:.1f}% | "
            f"{e['elo']:+.0f} [{e['low']:+.0f}, {e['high']:+.0f}] | "
            f"{q['elo']:+.0f} [{q['low']:+.0f}, {q['high']:+.0f}] | {bad} |"
        )
    L += [
        "",
        "## How games went",
        "",
        "| Comparison | Mean plies | Endings | Neural wins by | Neural losses by | Neural score as White / Black |",
        "|---|---|---|---|---|---|",
    ]
    for tag, p in s["comparisons"].items():
        L.append(
            f"| {tag} | {p['plies']['mean']} | {p['terminations']} | {p['a_wins_by_termination']} | "
            f"{p['a_losses_by_termination']} | {p['a_as_white_score']:.3f} / {p['a_as_black_score']:.3f} |"
        )
    L.append("")
    return "\n".join(L)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("speed")
    sp.add_argument("--positions", type=int, default=40)
    sp.add_argument("--nodes", type=int, default=2000, help="node budget per position")
    sp.add_argument("--rounds", type=int, default=8)
    sp.set_defaults(fn=cmd_speed)
    sa = sub.add_parser("sanity")
    sa.add_argument("--nodes", type=int, default=2000)
    sa.add_argument("--ref-games", type=int, default=40)
    sa.add_argument("--workers", type=int, default=4)
    sa.set_defaults(fn=cmd_sanity)
    m = sub.add_parser("match")
    m.add_argument("kind", choices=sorted(COMPARISONS), help="; ".join(f"{k}: {v}" for k, v in COMPARISONS.items()))
    m.add_argument("--n", type=int, default=20000, help="baseline node budget (decide, pessimistic, equal-nodes)")
    m.add_argument("--nn-nodes", type=int, help="neural node budget (decide, pessimistic)")
    m.add_argument("--depth", type=int, default=4, help="search depth for equal-depth")
    m.add_argument("--games", type=int, default=256)
    m.add_argument("--workers", type=int, default=6)
    m.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES)
    m.add_argument("--seed", type=int, default=0)
    m.add_argument("--out", default="results/nn-v1/games", help="directory for PGN game records (git-ignored)")
    m.set_defaults(fn=cmd_match)
    r = sub.add_parser("report")
    r.set_defaults(fn=cmd_report)
    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())

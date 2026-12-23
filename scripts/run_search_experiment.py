"""Experiment for issue #49: is selective search (null-move pruning + late-move
reductions) stronger than the plain search at equal node budgets?

Every measurement is a sub-command and writes one JSON file into ``--out``;
``report`` joins them into ``results/search-selective-v1/summary.{json,md}``.

    uv run python scripts/run_search_experiment.py match --a selective --b full --nodes 20000 --out OUT
    uv run python scripts/run_search_experiment.py match --a null-only --b full --nodes 5000 --out OUT
    uv run python scripts/run_search_experiment.py depth --out OUT
    uv run python scripts/run_search_experiment.py speed --out OUT
    uv run python scripts/run_search_experiment.py tactics --out OUT
    uv run python scripts/run_search_experiment.py sanity --out OUT
    uv run python scripts/run_search_experiment.py report --out OUT

Variants (the only place the two techniques are separated; the engine's public
option is just ``selective``):

    full       selective=False, the plain search
    selective  both techniques
    null-only  null-move pruning only
    lmr-only   late-move reductions only

All limits are node counts, never time. Both sides of a comparison get the same
budget, the arena's full opening pool and both colours. Nothing here uses an
outside engine.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import statistics
import sys
import time
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402

from chessbot.arena.elo import elo_difference, score_to_elo  # noqa: E402
from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    count_forfeits,
    play_match,
    write_pgn,
)
from chessbot.arena.openings import get_openings, select_openings  # noqa: E402
from chessbot.engine import EnginePlayer  # noqa: E402
from chessbot.engine.search import MATE_BOUND, Searcher  # noqa: E402

VARIANTS = {
    # name: (selective, null-move pruning, late-move reductions)
    "full": (False, False, False),
    "selective": (True, True, True),
    "null-only": (True, True, False),
    "lmr-only": (True, False, True),
}
GAMES = 256
REPO_RESULTS = Path(__file__).resolve().parents[1] / "results" / "search-selective-v1"


# ------------------------------------------------------------------ players
def make_searcher(variant: str) -> Searcher:
    selective, null_move, lmr = VARIANTS[variant]
    searcher = Searcher(selective=selective)
    searcher._use_null_move = null_move
    searcher._use_lmr = lmr
    return searcher


def make_player(variant: str, nodes: int) -> EnginePlayer:
    """A picklable factory target: ``partial(make_player, variant, nodes)``."""
    selective, null_move, lmr = VARIANTS[variant]
    player = EnginePlayer(nodes=nodes, selective=selective, name=f"{variant}-n{nodes}")
    player._searcher._use_null_move = null_move
    player._searcher._use_lmr = lmr
    return player


def factory(variant: str, nodes: int):
    return partial(make_player, variant, nodes)


# --------------------------------------------------------------- statistics
def t_quantile_975(df: int) -> float:
    """Two-sided 95% Student-t quantile (Cornish-Fisher expansion, exact enough
    for the 127 degrees of freedom used here; no SciPy needed)."""
    z = 1.959963984540054
    return (
        z
        + (z**3 + z) / (4 * df)
        + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df**2)
        + (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / (384 * df**3)
    )


def paired_interval(per_opening: list[float]) -> dict:
    """t-interval across openings of the mean per-opening score, in Elo.

    Each opening is one observation (the mean of its two colour-swapped games),
    so the two games of an opening, which share a position, are not counted as
    independent evidence.
    """
    n = len(per_opening)
    mean = statistics.fmean(per_opening)
    sd = statistics.stdev(per_opening) if n > 1 else 0.0
    half = t_quantile_975(n - 1) * sd / math.sqrt(n)
    low, high = mean - half, mean + half
    return {
        "openings": n,
        "mean_score": round(mean, 4),
        "sd": round(sd, 4),
        "elo": round(score_to_elo(mean), 1),
        "low": round(score_to_elo(low), 1),
        "high": round(score_to_elo(high), 1),
    }


def _fmt_bound(value: float | None, spec: str, inf: str) -> str:
    return inf if value is None else format(value, spec)


def _fmt_interval(low: float | None, high: float | None, spec: str) -> str:
    """``[lo, hi]``; an unmeasured end (``None``) is open: ``(-inf, hi]`` or ``[lo, +inf)``."""
    left, right = ("(" if low is None else "["), (")" if high is None else "]")
    return f"{left}{_fmt_bound(low, spec, '-inf')}, {_fmt_bound(high, spec, '+inf')}{right}"


def _fmt_point(est: dict, spec: str) -> str:
    """Point estimate of an Elo dict; an unmeasured one reads ``> low``, ``< high`` or ``undetermined``."""
    if est["elo"] is not None:
        return format(est["elo"], spec)
    if est["high"] is None and est["low"] is not None:
        return f"> {est['low']:{spec}}"
    if est["low"] is None and est["high"] is not None:
        return f"< {est['high']:{spec}}"
    return "undetermined"


def _fmt_est(est: dict, spec: str) -> str:
    """``point [lo, hi]`` with open ends handled."""
    return f"{_fmt_point(est, spec)} {_fmt_interval(est['low'], est['high'], spec)}"


def _widest(a: float | None, b: float | None, pick) -> float | None:
    """``min`` / ``max`` of two interval ends where ``None`` (open) is the widest."""
    return None if a is None or b is None else pick(a, b)


def _width(interval: dict) -> float:
    """Interval width; an open end makes it infinite."""
    if interval["low"] is None or interval["high"] is None:
        return math.inf
    return interval["high"] - interval["low"]


def widest(arena: dict, paired: dict) -> dict:
    """The ship rule uses the wider of the two intervals."""
    a_width = _width(arena)
    p_width = _width(paired)
    chosen, name = (arena, "arena") if a_width >= p_width else (paired, "paired")
    return {"which": name, "low": chosen["low"], "high": chosen["high"]}


# ------------------------------------------------------------------ matches
def run_match(
    a: str, b: str, nodes: int, games: int, workers: int, seed: int, out: Path, nodes_b: int | None = None
) -> dict:
    """``nodes_b`` differs from ``nodes`` only for the equal-time comparison."""
    nodes_b = nodes if nodes_b is None else nodes_b
    started = time.time()
    match = play_match(factory(a, nodes), factory(b, nodes_b), games, workers, DEFAULT_MAX_PLIES, seed)
    elapsed = time.time() - started
    wins, draws, losses = match.record()
    est = elo_difference(wins, draws, losses)
    per_opening = []
    for i in range(0, len(match.games), 2):
        pair = match.games[i : i + 2]
        per_opening.append((pair[0].score_for(match.a) + pair[1].score_for(match.a)) / 2)
    arena = {
        "elo": None if est.elo is None else round(est.elo, 1),
        "low": None if est.low is None else round(est.low, 1),
        "high": None if est.high is None else round(est.high, 1),
        "bound": est.bound,
    }
    paired = paired_interval(per_opening)
    summary = {
        "note": "Elo is relative to this match only, not an absolute rating.",
        "a": a,
        "b": b,
        "a_player": match.a,
        "b_player": match.b,
        "nodes_per_move": nodes,
        "nodes_per_move_b": nodes_b,
        "games": len(match.games),
        "a_wins": wins,
        "draws": draws,
        "a_losses": losses,
        "score": round(est.score, 4),
        "arena": arena,
        "paired": paired,
        "ship_interval": widest(arena, paired),
        "illegal_moves": {match.a: count_forfeits(match.games, match.a)["illegal_moves"],
                          match.b: count_forfeits(match.games, match.b)["illegal_moves"]},
        "exceptions": {match.a: count_forfeits(match.games, match.a)["exceptions"],
                       match.b: count_forfeits(match.games, match.b)["exceptions"]},
        "terminations": dict(sorted(_count(g.termination for g in match.games).items())),
        "openings_seed": seed,
        "per_opening_score": [round(s, 2) for s in per_opening],
        "command": f"match --a {a} --b {b} --nodes {nodes}"
        + (f" --nodes-b {nodes_b}" if nodes_b != nodes else "")
        + f" --games {games} --seed {seed}",
        "elapsed_seconds": round(elapsed, 1),
    }
    out.mkdir(parents=True, exist_ok=True)
    stem = f"match_{a}_vs_{b}_n{nodes}" + (f"_vs_n{nodes_b}" if nodes_b != nodes else "")
    write_pgn(match.games, out / f"{stem}.pgn")
    (out / f"{stem}.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


def _count(items) -> dict:
    counts: dict = {}
    for item in items:
        counts[item] = counts.get(item, 0) + 1
    return counts


# ---------------------------------------------------------- position sets
def sample_positions(count: int, seed: int) -> list[chess.Board]:
    """Seeded positions from the opening pool plus a few random plies (with
    some captures forced so material comes off), the same kind a game visits."""
    rng = random.Random(seed)
    pool = get_openings()
    boards = []
    while len(boards) < count:
        board = chess.Board()
        for uci in rng.choice(pool):
            board.push_uci(uci)
        for _ in range(rng.choice([0, 4, 10, 20, 40, 70])):
            moves = list(board.legal_moves)
            if not moves:
                break
            caps = [m for m in moves if board.is_capture(m)]
            board.push(rng.choice(caps) if caps and rng.random() < 0.4 else rng.choice(moves))
        if not board.is_game_over():
            boards.append(board)
    return boards


def run_depth(out: Path, budget: int = 20_000) -> dict:
    rows = []
    for i, board in enumerate(sample_positions(12, seed=4949)):
        row = {"fen": board.fen()}
        for variant in ("full", "selective"):
            r = make_searcher(variant).search(board, nodes=budget)
            row[variant] = {"depth": r.depth, "nodes": r.nodes}
        rows.append(row)
    summary = {
        "nodes_per_move": budget,
        "positions": rows,
        "mean_depth": {v: round(statistics.fmean(r[v]["depth"] for r in rows), 2) for v in ("full", "selective")},
    }
    (out / "depth.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


def run_speed(out: Path, budget: int = 5_000, repeats: int = 3) -> dict:
    """Wall-clock nodes per second. This is a report, not a limit: it never
    feeds back into any search. Variants are interleaved position by position so
    a busy machine slows them all alike."""
    boards = sample_positions(20, seed=777)
    names = ("full", "selective", "null-only", "lmr-only")
    rates: dict[str, list[float]] = {v: [] for v in names}
    for _ in range(repeats):
        nodes = dict.fromkeys(names, 0)
        seconds = dict.fromkeys(names, 0.0)
        for board in boards:
            for variant in names:
                searcher = make_searcher(variant)
                start = time.perf_counter()
                result = searcher.search(board, nodes=budget)
                seconds[variant] += time.perf_counter() - start
                nodes[variant] += result.nodes
        for variant in names:
            rates[variant].append(nodes[variant] / seconds[variant])
    result = {v: {"nodes_per_second": round(statistics.median(r)), "runs": [round(x) for x in r]} for v, r in rates.items()}
    summary = {"nodes_per_move": budget, "positions": len(boards), "repeats": repeats, "single_process": True, **result}
    summary["selective_vs_full_speed_ratio"] = round(
        result["selective"]["nodes_per_second"] / result["full"]["nodes_per_second"], 3
    )
    (out / "speed.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


# ----------------------------------------------------------- tactical safety
def _mates_in(board: chess.Board, k: int, checks_only: bool) -> bool:
    """Can the side to move force mate within ``k`` of its own moves? Exhaustive
    over the defender; the attacker may be restricted to checks (still a valid
    proof when it succeeds)."""
    for move in board.legal_moves:
        if checks_only and not board.gives_check(move):
            continue
        board.push(move)
        try:
            if board.is_checkmate():
                return True
            if k > 1 and not board.is_game_over() and all(
                _after_reply_mates(board, reply, k - 1) for reply in board.legal_moves
            ):
                return True
        finally:
            board.pop()
    return False


def _after_reply_mates(board: chess.Board, reply: chess.Move, k: int) -> bool:
    board.push(reply)
    try:
        return not board.is_game_over() and _mates_in(board, k, True)
    finally:
        board.pop()


def mating_first_moves(board: chess.Board, k: int) -> set[chess.Move]:
    """First moves after which mate is forced within ``k`` moves (proof by
    exhaustive search; for k=3 the attacker only needs to be able to prove it
    with checks, so the set can miss quiet mating moves but never contains a
    wrong one)."""
    good = set()
    for move in board.legal_moves:
        board.push(move)
        try:
            if board.is_checkmate():
                good.add(move)
            elif k > 1 and not board.is_game_over() and all(
                _after_reply_mates(board, reply, k - 1) for reply in board.legal_moves
            ):
                good.add(move)
        finally:
            board.pop()
    return good


def random_endgame(rng: random.Random) -> chess.Board | None:
    board = chess.Board(None)
    squares = rng.sample(range(64), 12)
    board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
    board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
    white = rng.choice([[chess.QUEEN], [chess.ROOK], [chess.QUEEN, chess.ROOK], [chess.ROOK, chess.ROOK],
                        [chess.QUEEN, chess.BISHOP], [chess.ROOK, chess.BISHOP, chess.KNIGHT],
                        [chess.QUEEN, chess.PAWN], [chess.ROOK, chess.PAWN, chess.PAWN]])
    black = rng.choice([[], [], [chess.PAWN], [chess.PAWN, chess.PAWN], [chess.KNIGHT], [chess.BISHOP],
                        [chess.ROOK], [chess.PAWN, chess.KNIGHT]])
    i = 2
    for colour, pieces in ((chess.WHITE, white), (chess.BLACK, black)):
        for piece_type in pieces:
            square = squares[i]
            i += 1
            if piece_type == chess.PAWN and chess.square_rank(square) in (0, 7):
                return None
            board.set_piece_at(square, chess.Piece(piece_type, colour))
    board.turn = chess.WHITE
    if not board.is_valid() or board.is_game_over() or board.is_check():
        return None
    return board


def tactical_positions(per_kind: dict[int, int], seed: int = 31337) -> dict[int, list[dict]]:
    """Positions where White has a proven forced mate in exactly k moves (no
    shorter mate exists), found by seeded random placement and exhaustive
    proof."""
    rng = random.Random(seed)
    found: dict[int, list[dict]] = {k: [] for k in per_kind}
    attempts = 0
    while any(len(found[k]) < per_kind[k] for k in per_kind) and attempts < 400_000:
        attempts += 1
        board = random_endgame(rng)
        if board is None:
            continue
        for k in sorted(per_kind):
            if len(found[k]) >= per_kind[k]:
                continue
            if k > 1 and mating_first_moves(board, k - 1):
                continue  # a shorter mate exists: not "exactly k"
            moves = mating_first_moves(board, k)
            if moves:
                found[k].append({"fen": board.fen(), "mates": sorted(m.uci() for m in moves)})
                break
    return found


def run_tactics(out: Path, per_kind: dict[int, int] | None = None) -> dict:
    """Does selective search at nominal depth N miss a forced mate that the
    full-width search at depth N finds?

    Below nominal depth 4 the selective search is the plain search (its
    techniques need three plies below the root's children), so only depths from
    4 up are measured: a rate pooled with depths where nothing can differ would
    only flatter the technique. "Found" means a mate score of at most k moves;
    for mates in one or two moves the move is also checked against the exhaustive
    proof, so a wrongly claimed mate would be counted separately."""
    per_kind = per_kind or {1: 40, 2: 100, 3: 50}
    positions = tactical_positions(per_kind)
    rows = []
    for k, items in positions.items():
        for depth in sorted({d for d in (4, 5, 6) if d >= 2 * k - 1 and not (k == 1 and d > 5)}):
            counts = {"full": 0, "selective": 0}
            both = missed = extra = false_mate = active = 0
            for item in items:
                board = chess.Board(item["fen"])
                mates = {chess.Move.from_uci(u) for u in item["mates"]}
                outcome = {}
                for variant in counts:
                    searcher = make_searcher(variant)
                    r = searcher.search(board, depth=depth)
                    found = r.score > MATE_BOUND and r.mate_in is not None and r.mate_in <= k
                    if found and k <= 2 and r.move not in mates:
                        false_mate += variant == "selective"
                        found = False
                    outcome[variant] = found
                    counts[variant] += found
                    if variant == "selective":
                        active += searcher.null_tries + searcher.lmr_reductions
                both += outcome["full"] and outcome["selective"]
                missed += outcome["full"] and not outcome["selective"]
                extra += outcome["selective"] and not outcome["full"]
            finds = both + missed
            rows.append({
                "mate_in": k, "nominal_depth": depth, "positions": len(items),
                "full_finds": counts["full"], "selective_finds": counts["selective"],
                "selective_misses_where_full_finds": missed,
                "selective_finds_where_full_misses": extra,
                "selective_false_mate_claims": false_mate,
                "miss_rate": round(missed / finds, 4) if finds else None,
                "selective_techniques_were_active": active > 0,
            })
    # The headline counts only rows where the techniques actually ran.
    live = [r for r in rows if r["selective_techniques_were_active"]]
    finds = sum(r["full_finds"] for r in live)
    missed = sum(r["selective_misses_where_full_finds"] for r in live)
    summary = {"rows": rows, "total_full_width_finds": finds, "total_selective_misses": missed,
               "overall_miss_rate": round(missed / finds, 4) if finds else None,
               "note": "depths below 4 omitted (selective search equals full-width search there); "
                       "the totals use only rows where a null move or reduction was actually tried"}
    (out / "tactics.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


# ------------------------------------------------------------------- sanity
def run_sanity(out: Path, workers: int, nodes: int = 2000, games: int = 40) -> dict:
    result = {}
    for opponent in ("greedy", "random"):
        match = play_match(factory("selective", nodes), opponent, games, workers, DEFAULT_MAX_PLIES, 0)
        w, d, l = match.record()
        result[opponent] = {
            "games": len(match.games), "wins": w, "draws": d, "losses": l,
            "illegal_moves": count_forfeits(match.games, match.a)["illegal_moves"],
            "exceptions": count_forfeits(match.games, match.a)["exceptions"],
        }
    # Determinism: the same budget twice gives the same games.
    first = play_match(factory("selective", 1000), factory("full", 1000), 8, workers, DEFAULT_MAX_PLIES, 3)
    second = play_match(factory("selective", 1000), factory("full", 1000), 8, 1, DEFAULT_MAX_PLIES, 3)
    result["deterministic_replay"] = [g.moves for g in first.games] == [g.moves for g in second.games]
    result["nodes_per_move"] = nodes
    (out / "sanity.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    return result


# ------------------------------------------------------------------- report
MATCH_ORDER = [
    ("deciding", "selective", "full", 20_000),
    ("early", "selective", "full", 5_000),
    ("ablation-null", "null-only", "full", 5_000),
    ("ablation-lmr", "lmr-only", "full", 5_000),
    ("ablation-null-20k", "null-only", "full", 20_000),
    ("ablation-lmr-20k", "lmr-only", "full", 20_000),
]


def _load(path: Path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def compare_runs(current: dict, previous: dict) -> dict:
    """Opening pairs whose score for A changed between two runs of the same
    comparison, and in which direction (computed from the stored per-opening
    scores; each is the mean of the opening's two colour-swapped games)."""
    now, before = current["per_opening_score"], previous["per_opening_score"]
    better = [i for i, (x, y) in enumerate(zip(now, before)) if x > y]
    worse = [i for i, (x, y) in enumerate(zip(now, before)) if x < y]
    return {
        "openings": len(now),
        "changed": len(better) + len(worse),
        "a_better_now": len(better),
        "a_worse_now": len(worse),
        "opening_indexes_a_better": better,
        "opening_indexes_a_worse": worse,
        "previous_record": [previous["a_wins"], previous["draws"], previous["a_losses"]],
        "previous_score": previous["score"],
    }


def build_report(out: Path, previous: Path | None = None) -> dict:
    matches = {}
    for label, a, b, nodes in MATCH_ORDER:
        data = _load(out / f"match_{a}_vs_{b}_n{nodes}.json")
        if data is not None:
            matches[label] = data
    for path in sorted(out.glob("match_selective_vs_full_n20000_vs_n*.json")):
        matches["equal-time"] = _load(path)  # selective's budget scaled by the measured speed ratio
    summary = {
        "issue": 49,
        "matches": matches,
        "depth": _load(out / "depth.json"),
        "speed": _load(out / "speed.json"),
        "tactics": _load(out / "tactics.json"),
        "sanity": _load(out / "sanity.json"),
    }
    if previous is not None:
        summary["changed_vs_previous_run"] = {}
        for label, m in matches.items():
            old = _load(previous / f"match_{m['a']}_vs_{m['b']}_n{m['nodes_per_move']}.json")
            if old is not None:
                summary["changed_vs_previous_run"][label] = compare_runs(m, old)
    deciding, early = matches.get("deciding"), matches.get("early")
    if deciding is not None:
        low = deciding["ship_interval"]["low"]
        above_zero = low is not None and low > 0  # an open low end is never above zero
        # "Does not contradict": the 5,000-node interval is not entirely below zero.
        no_contradiction = early is None or early["ship_interval"]["high"] is None or early["ship_interval"]["high"] > 0
        summary["ship_rule"] = {
            "deciding_interval_entirely_above_zero": above_zero,
            "early_result_does_not_contradict": bool(no_contradiction),
            "verdict": (
                "ship" if above_zero and no_contradiction
                else "weaker: do not ship"
                if deciding["ship_interval"]["high"] is not None and deciding["ship_interval"]["high"] < 0
                else "no measurable change: do not ship"
            ),
        }
    REPO_RESULTS.mkdir(parents=True, exist_ok=True)
    (REPO_RESULTS / "summary.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    (REPO_RESULTS / "summary.md").write_text(markdown(summary), encoding="utf-8")
    return summary


def markdown(s: dict) -> str:
    lines = ["# Selective search (null-move pruning + late-move reductions), issue #49", "",
             "Elo values are relative to each match only, not absolute ratings. Equal node budgets, "
             "256 games, full opening pool, both colours. A = first player.", "",
             "| comparison | nodes | A W/D/L | score | arena 95% | paired 95% | ship-rule interval | illegal / exceptions |",
             "|---|---|---|---|---|---|---|---|"]
    for label, m in s["matches"].items():
        arena, paired, ship = m["arena"], m["paired"], m["ship_interval"]
        bad = sum(m["illegal_moves"].values()), sum(m["exceptions"].values())
        lines.append(
            f"| {label}: {m['a']} vs {m['b']} | {m['nodes_per_move']} | {m['a_wins']}/{m['draws']}/{m['a_losses']} "
            f"| {m['score']:.3f} | {_fmt_est(arena, '+.0f')} "
            f"| {_fmt_est(paired, '+.0f')} "
            f"| {_fmt_interval(ship['low'], ship['high'], '+.0f')} ({ship['which']}) | {bad[0]} / {bad[1]} |"
        )
    if s.get("ship_rule"):
        lines += ["", f"Ship rule: {json.dumps(s['ship_rule'])}"]
    if s.get("depth"):
        d = s["depth"]
        lines += ["", f"Depth reached at {d['nodes_per_move']} nodes (mean over {len(d['positions'])} positions): "
                      f"full {d['mean_depth']['full']}, selective {d['mean_depth']['selective']}."]
    if s.get("speed"):
        sp = s["speed"]
        lines += ["", "Speed (nodes per second, single process, median of "
                      f"{sp['repeats']}): " + ", ".join(f"{v} {sp[v]['nodes_per_second']}" for v in VARIANTS)
                  + f"; selective/full = {sp['selective_vs_full_speed_ratio']}."]
    if s.get("tactics"):
        t = s["tactics"]
        lines += ["", "Tactical safety (selective misses a mate full-width finds at the same nominal depth, "
                      f"depths 4 and up): {t['total_selective_misses']} of {t['total_full_width_finds']} "
                      f"({t['overall_miss_rate']}).", "",
                  "| mate in | depth | positions | full finds | selective finds | selective misses | miss rate |",
                  "|---|---|---|---|---|---|---|"]
        lines += [f"| {r['mate_in']} | {r['nominal_depth']} | {r['positions']} | {r['full_finds']} | {r['selective_finds']} "
                  f"| {r['selective_misses_where_full_finds']} | {r['miss_rate']} |" for r in t["rows"]]
    if s.get("changed_vs_previous_run"):
        lines += ["", "Opening pairs whose score changed against the run before the stalemate fix "
                      "(A = first player):", ""]
        for label, c in s["changed_vs_previous_run"].items():
            lines.append(f"- {label}: {c['changed']} of {c['openings']} changed; A better in {c['a_better_now']}, "
                         f"worse in {c['a_worse_now']}.")
    lines += ["", "Notes (what is and is not known):",
              "- Ablation: no ablation number is claimed on the final code. The reviewer measured null-move-only "
              "against full at 20,000 nodes as +63 [+25, +103] on the code before the stalemate fix "
              "(https://github.com/dosbenq/chessbot/pull/51#issuecomment-7653588641). Which technique "
              "carries the gain is not established here.",
              "- Depth, speed, sanity and the 0-of-440 tactical figure below were measured on the code before the "
              "stalemate fix; the fix only moves one move generation ahead of the null-move attempt.",
              "- Tactical safety, as measured by the reviewer on proven mates: selective misses 3 of 47 mate-in-3 "
              "searches at equal nominal depth (late-move reductions), and a mate in 4 at depths 6 and 7; none turned a "
              "win into a non-win, and at 20,000 nodes both modes found them. The 0 of 440 came from an easy "
              "position set and measures little."]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("match", "depth", "speed", "tactics", "sanity", "report"):
        p = sub.add_parser(name)
        p.add_argument("--out", required=True, help="scratch directory for raw results and game records")
        p.add_argument("--workers", type=int, default=4)
        if name == "report":
            p.add_argument("--previous", help="directory of an earlier run, to count changed opening pairs")
        if name == "match":
            p.add_argument("--a", required=True, choices=sorted(VARIANTS))
            p.add_argument("--b", required=True, choices=sorted(VARIANTS))
            p.add_argument("--nodes", type=int, required=True)
            p.add_argument("--nodes-b", type=int, default=None, help="B's budget if different (equal-time run)")
            p.add_argument("--games", type=int, default=GAMES)
            p.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.cmd == "match":
        s = run_match(args.a, args.b, args.nodes, args.games, args.workers, args.seed, out, args.nodes_b)
        print(json.dumps({k: v for k, v in s.items() if k != "per_opening_score"}, indent=1))
    elif args.cmd == "depth":
        print(json.dumps(run_depth(out)["mean_depth"]))
    elif args.cmd == "speed":
        print(json.dumps(run_speed(out), indent=1))
    elif args.cmd == "tactics":
        print(json.dumps(run_tactics(out), indent=1))
    elif args.cmd == "sanity":
        print(json.dumps(run_sanity(out, args.workers), indent=1))
    else:
        build_report(out, Path(args.previous) if args.previous else None)
        print(markdown(json.loads((REPO_RESULTS / "summary.json").read_text())))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

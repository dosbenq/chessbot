"""Experiment #43: does the mop-up evaluation term gain Elo / convert won endgames?

Both sides always use the same search; the only difference is the evaluation
function (``evaluate_classic`` against ``evaluate_mopup``).

    uv run python scripts/run_mopup_experiment.py speed --out DIR/speed.json
    uv run python scripts/run_mopup_experiment.py conversion --out DIR/conversion.json
    uv run python scripts/run_mopup_experiment.py match --nodes 20000 --games 256 --workers 3 --scratch DIR
    uv run python scripts/run_mopup_experiment.py summarize --scratch DIR --out results/mop-up-v1

``match`` plays the openings in small chunks and appends every finished game to
``DIR/games-n<NODES>.jsonl``, so an interrupted run resumes where it stopped.
``summarize`` turns those records (plus the other sub-command outputs) into
``summary.json`` and ``summary.md``. Results depend only on node limits and
depths, never on the clock or the worker count.

Ship rule (issue #43), applied by ``ship_verdict`` to the 20,000-node match:
ship if the arena's 95% Elo interval is entirely above zero; or if it includes
zero, the point estimate is not negative and the depth-2 conversion rate
"improves clearly", fixed here before any result existed as: the pooled mate
rate over the four depth-2 rows (KQ and KR, both defenders) rises by at least
20 percentage points and no row gets worse. Never ship if the interval is
entirely below zero.
"""

from __future__ import annotations

import argparse
import functools
import json
import math
import random
import statistics
import sys
import time
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.elo import score_to_elo  # noqa: E402
from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    GameResult,
    GameTask,
    MatchResult,
    run_games,
)
from chessbot.arena.openings import select_openings  # noqa: E402
from chessbot.engine import EnginePlayer  # noqa: E402
from chessbot.engine.evaluate import evaluate_classic, evaluate_mopup, mopup_term  # noqa: E402

EVALUATIONS = {"classic": evaluate_classic, "mopup": evaluate_mopup}
OPENING_SEED = 0
CHUNK_OPENINGS = 8  # openings (16 games) per resumable chunk
FAR_AHEAD = 500  # centipawns (100/300/300/500/900): "far ahead in material"
VERY_FAR_AHEAD = 800
CLEAR_IMPROVEMENT_POINTS = 0.20  # pooled depth-2 mate rate must rise by this much
# Two-sided 95% critical value of Student's t with 127 degrees of freedom (128 openings).
T_CRIT_127 = 1.9787


# ---------------------------------------------------------------- players
def make_player(kind: str, nodes: int | None = None, depth: int | None = None) -> EnginePlayer:
    """Top-level factory so ``functools.partial(make_player, ...)`` is picklable."""
    suffix = f"n{nodes}" if nodes is not None else f"d{depth}"
    return EnginePlayer(depth=depth, nodes=nodes, name=f"{kind}-{suffix}", evaluate=EVALUATIONS[kind])


def player_source(kind: str, nodes: int | None = None, depth: int | None = None):
    return functools.partial(make_player, kind, nodes, depth)


# ------------------------------------------------------- endgame conversion
def random_endgame(piece: int, seed: int) -> chess.Board:
    """King + ``piece`` (queen or rook) against a bare king, strong side to move.

    Seeded and legal (the weak king is not in check, nobody is stalemated or
    mated). Odd seeds are colour-flipped so Black is the strong side half the
    time.
    """
    rng = random.Random(seed * 7919 + piece)
    while True:
        wk, bk, ps = rng.sample(range(64), 3)
        board = chess.Board(None)
        board.set_piece_at(wk, chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(bk, chess.Piece(chess.KING, chess.BLACK))
        board.set_piece_at(ps, chess.Piece(piece, chess.WHITE))
        board.turn = chess.WHITE
        if not board.is_valid() or board.is_game_over():
            continue
        break
    return board.mirror() if seed % 2 else board


def _edge_distance(sq: int) -> int:
    return min(sq & 7, 7 - (sq & 7), sq >> 3, 7 - (sq >> 3))


def defender_move(board: chess.Board, rng: random.Random | None) -> chess.Move:
    """Random (seeded) defender, or the one that maximises its king's edge distance."""
    moves = sorted(board.legal_moves, key=lambda m: m.uci())
    if rng is not None:
        return rng.choice(moves)

    def score(move: chess.Move) -> int:
        board.push(move)
        value = _edge_distance(board.king(not board.turn))
        board.pop()
        return value

    return max(moves, key=score)  # first best in uci order: deterministic


def play_conversion(
    board: chess.Board, player: EnginePlayer, defender: str, seed: int, max_plies: int = 200
) -> dict:
    """Play ``player`` (the strong side) against the defender; mate within the
    arena's fifty-move / threefold rules or fail. Returns outcome and half-moves."""
    strong = board.turn
    board = board.copy()
    rng = random.Random(seed) if defender == "random" else None
    plies = 0
    while plies < max_plies:
        if board.is_checkmate():
            return {"mated": True, "plies": plies, "end": "checkmate"}
        if board.is_stalemate():
            return {"mated": False, "plies": plies, "end": "stalemate"}
        if board.is_insufficient_material():
            return {"mated": False, "plies": plies, "end": "insufficient_material"}
        if board.is_repetition(3):
            return {"mated": False, "plies": plies, "end": "threefold_repetition"}
        if board.halfmove_clock >= 100:
            return {"mated": False, "plies": plies, "end": "fifty_moves"}
        if board.turn == strong:
            board.push(player.choose_move(board))
        else:
            board.push(defender_move(board, rng))
        plies += 1
    return {"mated": False, "plies": plies, "end": "ply_cap"}


def conversion_table(depths=(2, 3), count: int = 24, seed_base: int = 1000) -> list[dict]:
    rows = []
    for piece, label in ((chess.QUEEN, "KQ vs K"), (chess.ROOK, "KR vs K")):
        for depth in depths:
            for defender in ("edge", "random"):
                for kind in ("classic", "mopup"):
                    results = []
                    for i in range(count):
                        seed = seed_base + i
                        board = random_endgame(piece, seed)
                        player = make_player(kind, depth=depth)
                        results.append(play_conversion(board, player, defender, seed))
                    mates = [r["plies"] for r in results if r["mated"]]
                    ends: dict[str, int] = {}
                    for r in results:
                        if not r["mated"]:
                            ends[r["end"]] = ends.get(r["end"], 0) + 1
                    rows.append(
                        {
                            "endgame": label,
                            "depth": depth,
                            "defender": defender,
                            "evaluation": kind,
                            "positions": count,
                            "mated": len(mates),
                            "mean_halfmoves_to_mate": round(statistics.mean(mates), 1) if mates else None,
                            "median_halfmoves_to_mate": statistics.median(mates) if mates else None,
                            "failures": dict(sorted(ends.items())),
                        }
                    )
                    print(rows[-1], flush=True)
    return rows


# ------------------------------------------------------------------- speed
def _playout_positions(count: int, seed: int) -> list[chess.Board]:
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
            boards.append(board)
    return boards


def speed_report(repeats: int = 7) -> dict:
    """Interleaved timing of both evaluations, directly and inside a node-limited search."""
    positions = _playout_positions(1500, seed=3)
    active = [b for b in positions if mopup_term(b) != 0]
    endgames = [random_endgame(p, s) for p in (chess.QUEEN, chess.ROOK) for s in range(20)]
    out: dict = {"positions": len(positions), "positions_with_active_term": len(active)}

    def time_eval(fn, boards):
        t0 = time.perf_counter()
        for b in boards:
            fn(b)
        return (time.perf_counter() - t0) / len(boards) * 1e6

    best = {"classic": 1e9, "mopup": 1e9}
    for _ in range(repeats):  # interleaved: classic, mopup, classic, mopup ...
        for kind in ("classic", "mopup"):
            best[kind] = min(best[kind], time_eval(EVALUATIONS[kind], positions))
    out["microseconds_per_call_best_of_repeats"] = {k: round(v, 2) for k, v in best.items()}
    out["evaluation_overhead_percent"] = round((best["mopup"] / best["classic"] - 1) * 100, 1)

    def search_nps(boards, nodes):
        totals = {"classic": [0, 0.0], "mopup": [0, 0.0]}
        for rep in range(3):
            for board in boards:
                order = ("classic", "mopup") if rep % 2 == 0 else ("mopup", "classic")
                for kind in order:
                    player = make_player(kind, nodes=nodes)
                    t0 = time.process_time()
                    player.choose_move(board)
                    totals[kind][1] += time.process_time() - t0
                    totals[kind][0] += player.last_nodes
        return {k: round(n / t) for k, (n, t) in totals.items()}

    for label, boards in (("mixed_positions", positions[:40]), ("won_endgames", endgames)):
        nps = search_nps(boards, 3000)
        out[f"search_nodes_per_second_{label}"] = {
            **nps,
            "mopup_vs_classic_percent": round((nps["mopup"] / nps["classic"] - 1) * 100, 1),
        }
        print(label, nps, flush=True)
    return out


# ------------------------------------------------------------------- match
def _game_to_dict(g: GameResult) -> dict:
    return {
        "white": g.white, "black": g.black, "result": g.result, "termination": g.termination,
        "offender": g.offender, "detail": g.detail, "opening_index": g.opening_index,
        "opening": list(g.opening), "moves": list(g.moves),
    }


def _game_from_dict(d: dict) -> GameResult:
    return GameResult(
        d["white"], d["black"], d["result"], d["termination"], d["offender"], d["detail"],
        d["opening_index"], tuple(d["opening"]), tuple(d["moves"]),
    )


def load_games(path: Path) -> list[GameResult]:
    if not path.exists():
        return []
    return [_game_from_dict(json.loads(line)) for line in path.read_text().splitlines() if line.strip()]


def run_match(
    nodes: int | None, games: int, workers: int, scratch: Path, max_plies: int = DEFAULT_MAX_PLIES,
    depth: int | None = None,
) -> None:
    if games % 2:
        raise SystemExit("games must be even")
    if (nodes is None) == (depth is None):
        raise SystemExit("give exactly one of --nodes and --depth")
    openings = select_openings(games // 2, OPENING_SEED)
    tag = f"n{nodes}" if nodes is not None else f"d{depth}"
    path = scratch / f"games-{tag}.jsonl"
    done = {g.opening_index for g in load_games(path)}
    a, b = player_source("mopup", nodes, depth), player_source("classic", nodes, depth)
    todo = [i for i in range(len(openings)) if i not in done]
    for start in range(0, len(todo), CHUNK_OPENINGS):
        chunk = todo[start : start + CHUNK_OPENINGS]
        tasks = []
        for i in chunk:  # mopup is White, then Black, on each opening
            tasks.append(GameTask(a, b, i, openings[i], max_plies))
            tasks.append(GameTask(b, a, i, openings[i], max_plies))
        t0 = time.time()
        results = run_games(tasks, workers)
        with path.open("a") as fh:
            for g in results:
                fh.write(json.dumps(_game_to_dict(g)) + "\n")
        print(f"{tag}: openings {chunk[0]}..{chunk[-1]} done in {time.time() - t0:.0f}s", flush=True)


# ---------------------------------------------------------------- analysis
_CP = {chess.PAWN: 100, chess.KNIGHT: 300, chess.BISHOP: 300, chess.ROOK: 500, chess.QUEEN: 900}


def material_lead(board: chess.Board, colour: bool) -> int:
    total = 0
    for pt, value in _CP.items():
        total += value * (len(board.pieces(pt, colour)) - len(board.pieces(pt, not colour)))
    return total


def final_board(game: GameResult) -> chess.Board:
    board = chess.Board()
    for uci in game.moves:
        board.push_uci(uci)
    return board


def _t_crit(df: int) -> float:
    """Two-sided 95% Student t critical value (Cornish-Fisher expansion, fine for df >= ~10)."""
    z = 1.959964
    return z + (z**3 + z) / (4 * df) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df**2)


def paired_interval(games: list[GameResult], name: str) -> dict:
    """Per-opening mean score of ``name`` (both colours), with a t-interval across openings, in Elo."""
    per: dict[int, list[float]] = {}
    for g in games:
        per.setdefault(g.opening_index, []).append(g.score_for(name))
    means = [sum(v) / len(v) for _, v in sorted(per.items())]
    n = len(means)
    mean = sum(means) / n
    se = statistics.stdev(means) / math.sqrt(n)
    crit = T_CRIT_127 if n == 128 else _t_crit(n - 1)
    lo, hi = mean - crit * se, mean + crit * se

    def elo(score: float) -> float:
        return score_to_elo(min(max(score, 1e-6), 1 - 1e-6))

    return {
        "openings": n,
        "mean_score": round(mean, 4),
        "score_interval": [round(lo, 4), round(hi, 4)],
        "elo": round(elo(mean), 1),
        "elo_interval": [round(elo(lo), 1), round(elo(hi), 1)],
        "per_opening_scores": [round(m, 3) for m in means],
    }


def analyse_match(games: list[GameResult], a: str, b: str, max_plies: int) -> dict:
    match = MatchResult(a, b, tuple(games), max_plies)
    w, d, l = match.record()
    est = match.elo()
    out = {
        "a": a, "b": b, "games": len(games), "a_wins": w, "draws": d, "a_losses": l,
        "score": round((w + d / 2) / len(games), 4),
        "arena_elo": round(est.elo, 1), "arena_interval": [round(est.low, 1), round(est.high, 1)],
        "paired": paired_interval(games, a),
        "terminations": {},
        "forfeits": [g.termination for g in games if g.termination in ("illegal_move", "exception")],
    }
    for g in games:
        out["terminations"][g.termination] = out["terminations"].get(g.termination, 0) + 1
    # Draws (fifty-move rule, repetition, ply cap) while one side was far ahead in material.
    ahead = {
        n: {"fifty_moves": 0, "threefold_repetition": 0, "ply_cap": 0, "total": 0,
            "total_very_far_ahead": 0, "mopup_term_active_at_end": 0}
        for n in (a, b)
    }
    for g in games:
        if g.termination not in ("fifty_moves", "threefold_repetition", "ply_cap"):
            continue
        board = final_board(g)
        lead_white = material_lead(board, chess.WHITE)
        if abs(lead_white) < FAR_AHEAD:
            continue
        leader = g.white if lead_white > 0 else g.black
        row = ahead[leader]
        row[g.termination] += 1
        row["total"] += 1
        row["total_very_far_ahead"] += abs(lead_white) >= VERY_FAR_AHEAD
        row["mopup_term_active_at_end"] += mopup_term(board) != 0
    # How often the term mattered at all: games in which it was active at some ply, and
    # opening pairs (same opening, colours swapped) whose two games contain different moves,
    # i.e. where the evaluation change altered play, and whose scores for ``a`` differ from
    # what two identical engines would give (1.0 in total: one win, one loss, or two draws).
    active_games = 0
    for g in games:
        board = chess.Board()
        for uci in g.moves:
            board.push_uci(uci)
            if mopup_term(board) != 0:
                active_games += 1
                break
    by_opening: dict[int, list[GameResult]] = {}
    for g in games:
        by_opening.setdefault(g.opening_index, []).append(g)
    diverged = changed = 0
    for pair in by_opening.values():
        if len(pair) == 2 and pair[0].moves != pair[1].moves:
            diverged += 1
        if len(pair) == 2 and abs(sum(g.score_for(a) for g in pair) - 1.0) > 1e-9:
            changed += 1
    out["term_reach"] = {
        "games_where_term_was_active_at_some_ply": active_games,
        "opening_pairs_with_different_move_lists": diverged,
        "opening_pairs_where_a_scored_other_than_1_of_2": changed,
    }
    out["changed_pairs"] = changed_pairs(games, a)
    out["changed_pairs_favouring_mopup"] = sum(c["favours"] == "mopup" for c in out["changed_pairs"])
    out["changed_pairs_favouring_classic"] = sum(c["favours"] == "classic" for c in out["changed_pairs"])
    out["draws_while_far_ahead"] = {
        "threshold_centipawns": FAR_AHEAD,
        "note": (
            "final position of a fifty-move, threefold or ply-cap draw with one side at least this far ahead "
            "on 100/300/300/500/900; credited to the side that was ahead"
        ),
        "by_leader": ahead,
    }
    return out


def changed_pairs(games: list[GameResult], a: str) -> list[dict]:
    """Opening pairs (same opening, colours swapped) whose results differ between the versions.

    Game 1 has ``a`` (mop-up) as White, game 2 has the classic version as White, so the
    two games would be identical for identical engines; a pair is "changed" when the
    White-perspective results differ.
    """
    by_opening: dict[int, list[GameResult]] = {}
    for g in games:
        by_opening.setdefault(g.opening_index, []).append(g)
    rows = []
    for index, pair in sorted(by_opening.items()):
        mop_white = next(g for g in pair if g.white == a)
        cls_white = next(g for g in pair if g.black == a)
        if mop_white.result == cls_white.result:
            continue

        def active(g: GameResult) -> bool:
            board = chess.Board()
            for uci in g.moves:
                board.push_uci(uci)
                if mopup_term(board) != 0:
                    return True
            return False

        # Score of the mop-up version over the pair: 1.0 for identical engines.
        pair_score = sum(g.score_for(a) for g in pair)
        rows.append({
            "opening_index": index,
            "mopup_pair_score_of_2": pair_score,
            "favours": "mopup" if pair_score > 1 else "classic",
            "mopup_as_white": {"result": mop_white.result, "ended": mop_white.termination, "plies": len(mop_white.moves)},
            "classic_as_white": {"result": cls_white.result, "ended": cls_white.termination, "plies": len(cls_white.moves)},
            "term_active_in_either_game": active(mop_white) or active(cls_white),
        })
    return rows


def ladder_gate_check(pgn_path: Path) -> dict:
    """Was the mop-up gate open in the fifty-move draws between engine depths of a ladder PGN?

    For each such game: the engine with the larger depth is "deeper"; report the material lead
    at the end (100/300/300/500/900), whether ``mopup_term`` is non-zero in the final position,
    and in how many of the last 100 plies' positions it was. Only aggregate facts are returned
    (no file paths).
    """
    import chess.pgn

    rows = []
    with open(pgn_path) as fh:
        while (game := chess.pgn.read_game(fh)) is not None:
            h = game.headers
            if h.get("Termination") != "fifty_moves":
                continue
            if not (h["White"].startswith("engine:depth=") and h["Black"].startswith("engine:depth=")):
                continue
            depth_w, depth_b = int(h["White"].split("=")[1]), int(h["Black"].split("=")[1])
            board = game.board()
            open_flags = []
            for move in game.mainline_moves():
                board.push(move)
                open_flags.append(mopup_term(board) != 0)
            lead_white = material_lead(board, chess.WHITE)
            deeper_white = depth_w > depth_b
            lead_deeper = lead_white if deeper_white else -lead_white
            last = open_flags[-100:]
            rows.append({
                "depths_white_black": [depth_w, depth_b],
                "plies": len(open_flags),
                "deeper_engine_lead_cp_at_end": lead_deeper,
                "gate_open_in_final_position": bool(open_flags[-1]),
                "gate_open_plies_of_last_100": sum(last),
                "weak_side_pawns_at_end": len(board.pieces(chess.PAWN, chess.BLACK if lead_white > 0 else chess.WHITE)),
                "weak_side_piece_cp_at_end": sum(
                    _CP[pt] * len(board.pieces(pt, chess.BLACK if lead_white > 0 else chess.WHITE))
                    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN)
                ),
            })
    return {
        "note": "fifty-move draws between two engine depths in a baseline ladder run; gate = loser pawnless with at most a rook of pieces, winner leads by at least a rook and owns at least a rook of pieces",
        "games": rows,
        "games_with_gate_open_at_end": sum(r["gate_open_in_final_position"] for r in rows),
        "games_with_gate_open_in_any_of_last_100": sum(r["gate_open_plies_of_last_100"] > 0 for r in rows),
    }


def ship_verdict(m20: dict, conv: list[dict]) -> dict:
    """Apply the ship rule of issue #43 exactly (the 20,000-node match decides)."""
    lo, hi = m20["arena_interval"]
    point = m20["arena_elo"]
    rows = {(r["endgame"], r["defender"], r["evaluation"]): r for r in conv if r["depth"] == 2}
    cells = [(e, dfn) for e in ("KQ vs K", "KR vs K") for dfn in ("edge", "random")]
    old = [rows[(e, dfn, "classic")]["mated"] for e, dfn in cells]
    new = [rows[(e, dfn, "mopup")]["mated"] for e, dfn in cells]
    total = sum(rows[(e, dfn, "mopup")]["positions"] for e, dfn in cells)
    pooled_gain = (sum(new) - sum(old)) / total
    clearly = pooled_gain >= CLEAR_IMPROVEMENT_POINTS and all(n >= o for o, n in zip(old, new))
    if lo > 0:
        verdict, reason = "ship", "the 95% interval is entirely above zero"
    elif hi < 0:
        verdict, reason = "do not ship", "the 95% interval is entirely below zero"
    elif point >= 0 and clearly:
        verdict, reason = "ship", "interval includes zero, point estimate not negative, depth-2 conversion improves clearly"
    else:
        verdict = "no measurable change (do not ship)"
        reason = "interval includes zero and the second clause is not met (point estimate negative or conversion not clearly better)"
    return {
        "verdict": verdict,
        "reason": reason,
        "deciding_interval": "arena interval, 20,000 nodes",
        "clearly_improves_definition": "pooled depth-2 mate rate up by >= 20 percentage points and no row worse",
        "depth2_pooled_mate_rate_gain_points": round(pooled_gain * 100, 1),
        "depth2_rows_old_new": {f"{e} / {dfn}": [o, n] for (e, dfn), o, n in zip(cells, old, new)},
    }


LIMITATIONS = [
    "The conversion table (all 96 positions per depth-2 row set) used only two simple defenders: a seeded random one and one that "
    "maximises its king's distance from the edge. The result does not hold against every defender. The independent review of "
    "this pull request, with three other defenders including the engine itself defending at depth 2, found king and queen "
    "still 24/24 but king and rook 22/24 and 19/24 (pooled over five defenders: 86/240 before, 233/240 after), and king, bishop and "
    "knight at depth 3 going from 0/12 to 9/12 (figures from the reviewer, not measured by this script).",
    "At depth 2 one of the 8 changed opening pairs went to classic (opening 46: mop-up drew king and rook against king by the "
    "fifty-move rule where classic mated); 7 went to mop-up. At 20,000 nodes the single changed pair (opening 94) went against mop-up.",
    "Known defect, issue #53: the gate also opens for two knights and for same-coloured bishops against a bare king, which cannot "
    "force mate, and the bonus (80 to 224 cp) exceeds a pawn's value, so with minor pieces only the engine can give up its last "
    "pawn into a dead draw. The review lists five positions where classic wins and mop-up draws. The term is therefore not "
    "\"never worse\" and should not be made the default until #53 is resolved and re-measured. The term and its gate were not "
    "changed in this pull request, because that would invalidate every measurement here.",
    "No special handling of king, bishop and knight against king (corner choice).",
    "The gate needs the losing side pawnless with at most a rook of pieces, so it never fires when the loser keeps a pawn.",
]


def markdown(summary: dict) -> str:
    lines = ["# Mop-up evaluation experiment (issue #43)", ""]
    rule = summary["ship_rule"]
    lines += [f"Verdict: **{rule['verdict']}** ({rule['reason']}).", ""]
    for key in ("match_n20000", "match_n5000"):
        m = summary.get(key)
        if not m:
            continue
        lines += [
            f"## {key.split('_n')[1]} nodes per move: {m['a']} vs {m['b']} ({m['games']} games)", "",
            "| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% |",
            "|---|---|---|---|---|---|---|---|",
            f"| {m['a_wins']} | {m['draws']} | {m['a_losses']} | {m['score']} | {m['arena_elo']:+} | "
            f"[{m['arena_interval'][0]:+}, {m['arena_interval'][1]:+}] | {m['paired']['elo']:+} | "
            f"[{m['paired']['elo_interval'][0]:+}, {m['paired']['elo_interval'][1]:+}] |",
            "", f"Terminations: {m['terminations']}", "", f"Reach of the term: {m['term_reach']}", "",
            "Opening pairs whose result changed: "
            + (", ".join(f"opening {c['opening_index']} favours {c['favours']}" for c in m["changed_pairs"]) or "none") + ".", "",
            "Draws (fifty-move, repetition, ply cap) with one side >= 500 cp ahead at the end, by the side ahead:", "",
            "| leader | fifty-move | repetition | ply cap | total | of which >= 800 | term active at the end |",
            "|---|---|---|---|---|---|---|",
        ]
        for name, r in m["draws_while_far_ahead"]["by_leader"].items():
            lines.append(
                f"| {name} | {r['fifty_moves']} | {r['threefold_repetition']} | {r['ply_cap']} | {r['total']} "
                f"| {r['total_very_far_ahead']} | {r['mopup_term_active_at_end']} |"
            )
        lines.append("")
    if "conversion" in summary:
        lines += [
            "## Endgame conversion (strong side mates within the fifty-move rule)", "",
            "| endgame | depth | defender | evaluation | mated | mean half-moves | failures |",
            "|---|---|---|---|---|---|---|",
        ]
        for r in summary["conversion"]:
            lines.append(
                f"| {r['endgame']} | {r['depth']} | {r['defender']} | {r['evaluation']} | "
                f"{r['mated']}/{r['positions']} | {r['mean_halfmoves_to_mate']} | {r['failures']} |"
            )
        lines.append("")
    if "speed" in summary:
        lines += ["## Speed", "", "```", json.dumps(summary["speed"], indent=1), "```", ""]
    sup = summary.get("supplementary_equal_depth")
    if sup:
        lines += [
            "## Supplementary: equal depth (information only, declared after the first result)", "",
            "Declared on the issue after the first result and run afterwards. The ship rule was not changed and the verdict "
            "of this pull request remains \"no measurable change, does not ship\". The classic evaluation stays the default.", "",
            "| depth | W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions | pairs changed |",
            "|---|---|---|---|---|---|---|---|---|---|---|",
        ]
        for key, m in sup.items():
            lines.append(
                f"| {key[-1]} | {m['a_wins']} | {m['draws']} | {m['a_losses']} | {m['score']} | {m['arena_elo']:+} | "
                f"[{m['arena_interval'][0]:+}, {m['arena_interval'][1]:+}] | {m['paired']['elo']:+} | "
                f"[{m['paired']['elo_interval'][0]:+}, {m['paired']['elo_interval'][1]:+}] | {len(m['forfeits'])} | "
                f"{len(m['changed_pairs'])} ({m['changed_pairs_favouring_mopup']} favour mop-up, "
                f"{m['changed_pairs_favouring_classic']} classic) |"
            )
        for key, m in sup.items():
            lines += ["", f"Depth {key[-1]}: terminations {m['terminations']}; reach {m['term_reach']}", "",
                      "| leader | fifty-move | repetition | ply cap | total >= 500 cp | of which >= 800 | term active at the end |",
                      "|---|---|---|---|---|---|---|"]
            for name, r in m["draws_while_far_ahead"]["by_leader"].items():
                lines.append(f"| {name} | {r['fifty_moves']} | {r['threefold_repetition']} | {r['ply_cap']} | {r['total']} | {r['total_very_far_ahead']} | {r['mopup_term_active_at_end']} |")
            lines += ["", f"Opening pairs whose result changed at depth {key[-1]} (White-perspective results; mop-up as White in the first game, classic as White in the second):", ""]
            if m["changed_pairs"]:
                lines += ["| opening | mop-up as White | classic as White | favours | term active |", "|---|---|---|---|---|"]
                for c in m["changed_pairs"]:
                    x, y = c["mopup_as_white"], c["classic_as_white"]
                    lines.append(f"| {c['opening_index']} | {x['result']} {x['ended']} ({x['plies']} plies) | {y['result']} {y['ended']} ({y['plies']} plies) | {c['favours']} | {c['term_active_in_either_game']} |")
            else:
                lines.append("None.")
        lines.append("")
    lines += ["## Known limitations", ""] + [f"- {t}" for t in LIMITATIONS] + [""]
    if "ladder_gate" in summary:
        lines += ["## Gate check against the baseline ladder's fifty-move draws (information only)", "", "```", json.dumps(summary["ladder_gate"], indent=1), "```", ""]
    if "meta" in summary:
        lines += ["## Provenance", "", "```", json.dumps(summary["meta"], indent=1), "```", ""]
    return "\n".join(lines)


def summarize(scratch: Path, out: Path) -> None:
    summary: dict = {
        "note": (
            "Elo is relative to these matches only, not an absolute rating. Both sides use the same "
            "search; only the evaluation differs."
        ),
    }
    for nodes in (5000, 20000):
        games = load_games(scratch / f"games-n{nodes}.jsonl")
        if games:
            summary[f"match_n{nodes}"] = analyse_match(
                games, f"mopup-n{nodes}", f"classic-n{nodes}", DEFAULT_MAX_PLIES
            )
    for depth in (2, 3):
        games = load_games(scratch / f"games-d{depth}.jsonl")
        if games:
            m = analyse_match(games, f"mopup-d{depth}", f"classic-d{depth}", DEFAULT_MAX_PLIES)
            summary.setdefault("supplementary_equal_depth", {})[f"match_d{depth}"] = m
    for name in ("ladder_gate", "conversion", "speed", "meta"):
        p = scratch / f"{name}.json"
        if p.exists():
            summary[name] = json.loads(p.read_text())
    if "match_n20000" in summary and "conversion" in summary:
        summary["ship_rule"] = ship_verdict(summary["match_n20000"], summary["conversion"])
    else:
        summary["ship_rule"] = {"verdict": "incomplete", "reason": "inputs missing"}
    summary["known_limitations"] = LIMITATIONS
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    (out / "summary.md").write_text(markdown(summary) + "\n")
    print(markdown(summary))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("speed")
    sp.add_argument("--out")
    c = sub.add_parser("conversion")
    c.add_argument("--out")
    c.add_argument("--count", type=int, default=24)
    c.add_argument("--seed-base", type=int, default=1000)
    m = sub.add_parser("match")
    m.add_argument("--nodes", type=int)
    m.add_argument("--depth", type=int, help="equal fixed depth instead of equal nodes (supplementary)")
    m.add_argument("--games", type=int, default=256)
    m.add_argument("--workers", type=int, default=3)
    m.add_argument("--scratch", required=True)
    lg = sub.add_parser("ladder-gate")
    lg.add_argument("--pgn", required=True)
    lg.add_argument("--out", required=True)
    s = sub.add_parser("summarize")
    s.add_argument("--scratch", required=True)
    s.add_argument("--out", required=True)
    args = parser.parse_args()
    if args.cmd == "speed":
        rep = speed_report()
        print(json.dumps(rep, indent=1))
        if args.out:
            Path(args.out).write_text(json.dumps(rep, indent=1))
    elif args.cmd == "conversion":
        rows = conversion_table(count=args.count, seed_base=args.seed_base)
        if args.out:
            Path(args.out).write_text(json.dumps(rows, indent=1))
    elif args.cmd == "match":
        scratch = Path(args.scratch)
        scratch.mkdir(parents=True, exist_ok=True)
        run_match(args.nodes, args.games, min(args.workers, 3), scratch, depth=args.depth)
    elif args.cmd == "ladder-gate":
        res = ladder_gate_check(Path(args.pgn))
        Path(args.out).write_text(json.dumps(res, indent=1))
        print(json.dumps(res, indent=1))
    else:
        summarize(Path(args.scratch), Path(args.out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

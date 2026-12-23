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
import concurrent.futures
import functools
import json
import math
import random
import statistics
import sys
import time
import zlib
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.elo import score_to_elo  # noqa: E402
from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    _natural_end,
    GameResult,
    GameTask,
    MatchResult,
    run_games,
)
from chessbot.arena.openings import select_openings  # noqa: E402
from chessbot.engine import EnginePlayer  # noqa: E402
from chessbot.engine.evaluate import evaluate_classic, evaluate_mopup, mopup_term  # noqa: E402

# ------------------------------------------------- the first version of the term
# A frozen copy of the issue #43 / PR #50 term and gate (``mopup_term`` as of that
# pull request), kept here so that the "before" column of issue #53 can be re-measured
# at any time, on the same positions, from this one file. It has its own constants on
# purpose: later changes to the live term must not move it. A test checks it equal to
# the original on seeded positions.
_V1_PIECE_CP = (0, 100, 300, 300, 500, 900, 0)
_V1_CENTRE_DISTANCE = tuple(
    max(3 - (sq & 7), (sq & 7) - 4) + max(3 - (sq >> 3), (sq >> 3) - 4) for sq in range(64)
)


def mopup_term_v1(board: chess.Board) -> int:
    pawns = board.pawns
    white = board.occupied_co[chess.WHITE]
    black = board.occupied_co[chess.BLACK]
    white_pawns = (pawns & white).bit_count()
    black_pawns = (pawns & black).bit_count()
    if white_pawns and black_pawns:
        return 0
    pieces_w = pieces_b = 0
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        bb = board.pieces_mask(pt, chess.WHITE) | board.pieces_mask(pt, chess.BLACK)
        value = _V1_PIECE_CP[pt]
        pieces_w += value * (bb & white).bit_count()
        pieces_b += value * (bb & black).bit_count()
    lead = pieces_w + 100 * white_pawns - pieces_b - 100 * black_pawns
    if lead >= 500 and not black_pawns and pieces_b <= 500 and pieces_w >= 500:
        strong_is_white = True
    elif -lead >= 500 and not white_pawns and pieces_w <= 500 and pieces_b >= 500:
        strong_is_white = False
    else:
        return 0
    wk = board.king(chess.WHITE)
    bk = board.king(chess.BLACK)
    if wk is None or bk is None:
        return 0
    distance = abs((wk & 7) - (bk & 7)) + abs((wk >> 3) - (bk >> 3))
    weak_king = bk if strong_is_white else wk
    bonus = 20 * _V1_CENTRE_DISTANCE[weak_king] + 8 * (14 - distance)
    return bonus if strong_is_white == (board.turn == chess.WHITE) else -bonus


def evaluate_mopup_v1(board: chess.Board) -> int:
    """The classic evaluation plus the first version of the term (issue #43)."""
    return evaluate_classic(board) + mopup_term_v1(board)


EVALUATIONS = {"classic": evaluate_classic, "mopup": evaluate_mopup, "mopup_v1": evaluate_mopup_v1}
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


def _position_seed(seed: int, board: chess.Board) -> int:
    """A number that depends only on (seed, position), never on how the game got there."""
    return zlib.crc32(f"{seed}|{board.board_fen()}|{board.turn}".encode())


def defender_choose(kind: str, board: chess.Board, seed: int, depth: int | None = None) -> chess.Move:
    """The weak side's move for the never-worse suite and the extended conversion table.

    Every defender is a pure function of the position (and the seed), so the classic and the
    mop-up version face exactly the same defender wherever their games reach the same position.

    * ``engine2``: this engine with the classic evaluation, depth 2 (the defender the bot meets).
    * ``engineD``: the same, at the attacker's depth.
    * ``random``: uniform among legal moves, chosen from a hash of (seed, position).
    * ``edge``: keeps its king as far from the edge as it can (ties: first move in UCI order).
    * ``mobility``: maximises its own number of legal moves afterwards (ties: first in UCI order).
    """
    if kind in ("engine2", "engineD"):
        player = EnginePlayer(depth=2 if kind == "engine2" else depth, evaluate=evaluate_classic)
        return player.choose_move(board)
    moves = sorted(board.legal_moves, key=lambda m: m.uci())
    if kind == "random":
        return moves[_position_seed(seed, board) % len(moves)]
    if kind == "edge":
        return defender_move(board, None)
    if kind == "mobility":
        def mobility(move: chess.Move) -> int:
            board.push(move)
            value = board.legal_moves.count()
            board.pop()
            return value
        return max(moves, key=mobility)
    raise ValueError(f"unknown defender {kind!r}")


def play_conversion(
    board: chess.Board, player: EnginePlayer, defender: str, seed: int, max_plies: int = 200,
    depth: int | None = None,
) -> dict:
    """Play ``player`` (the strong side) against the defender; mate within the
    arena's fifty-move / threefold rules or fail. Returns outcome and half-moves."""
    strong = board.turn
    board = board.copy()
    rng = random.Random(seed) if defender == "random" else None
    pure = defender in ("engine2", "engineD", "mobility")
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
        elif pure:
            board.push(defender_choose(defender, board, seed, depth))
        else:
            board.push(defender_move(board, rng))
        plies += 1
    return {"mated": False, "plies": plies, "end": "ply_cap"}


def conversion_table(
    depths=(2, 3), count: int = 24, seed_base: int = 1000,
    defenders=("edge", "random"), kinds=("classic", "mopup"),
) -> list[dict]:
    rows = []
    for piece, label in ((chess.QUEEN, "KQ vs K"), (chess.ROOK, "KR vs K")):
        for depth in depths:
            for defender in defenders:
                for kind in kinds:
                    results = []
                    for i in range(count):
                        seed = seed_base + i
                        board = random_endgame(piece, seed)
                        player = make_player(kind, depth=depth)
                        results.append(play_conversion(board, player, defender, seed, depth=depth))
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


# ------------------------------------------------- never-worse suite (issue #53)
#
# "Worse" is defined before any result is looked at: a *cell* is one (position, search depth,
# defender). In a cell the strong side plays a whole game against the defender under the
# arena's rules (checkmate, stalemate, insufficient material, threefold, fifty moves, 300-ply
# cap); it scores 1 for a win, 0.5 for a draw, 0 for a loss. The same cell is played with the
# classic evaluation and with the mop-up evaluation under test, same search, same defender.
# The mop-up version is *worse* in the cell if its score is lower than classic's, *better* if
# higher, *same* otherwise. A *position* is worse if it is worse in any of its cells, better if
# it is not worse and better in some cell, same otherwise.
#
# Families (name, strong pieces, strong pawns, weak pieces, weak pawns, bishop squares, count).
# Sizes and seeds are fixed here, before any measurement. The strong side is White for even
# seeds and Black for odd ones (the position is colour-flipped); the strong side is to move
# unless bit 1 of the seed is set.
SUITE_FAMILIES = [
    ("KNNP v KP", "NN", 1, "", 1, None, 40),
    ("KBBP v KP, same-coloured bishops", "BB", 1, "", 1, "same", 40),
    ("KBBP v KP, opposite-coloured bishops", "BB", 1, "", 1, "opposite", 40),
    ("KNNP v K", "NN", 1, "", 0, None, 40),
    ("KBBP v K, same-coloured bishops", "BB", 1, "", 0, "same", 30),
    ("KBBP v K, opposite-coloured bishops", "BB", 1, "", 0, "opposite", 30),
    ("KBNP v KP", "BN", 1, "", 1, None, 30),
    ("KBNP v K", "BN", 1, "", 0, None, 30),
    ("KRP v KP", "R", 1, "", 1, None, 40),
    ("KRBP v KBP", "RB", 1, "B", 1, None, 30),
    ("KQ v K", "Q", 0, "", 0, None, 24),
    ("KR v K", "R", 0, "", 0, None, 24),
    ("KQP v K", "Q", 1, "", 0, None, 30),
    ("KRP v K", "R", 1, "", 0, None, 30),
    ("KRRP v KR", "RR", 1, "R", 0, None, 30),
    ("KQP v KR", "Q", 1, "R", 0, None, 30),
    ("KRNP v KN", "RN", 1, "N", 0, None, 30),
]
SUITE_SEED_BASE = 5300
SUITE_DEPTHS = (2, 3, 4)
SUITE_DEFENDERS = ("engine2", "engineD", "random", "edge", "mobility")
_PIECE_LETTER = {"N": chess.KNIGHT, "B": chess.BISHOP, "R": chess.ROOK, "Q": chess.QUEEN}


def _square_colour(sq: int) -> int:
    return (sq & 7) + (sq >> 3) & 1


def suite_position(family: int, index: int) -> tuple[str, bool]:
    """(FEN, strong colour) of position ``index`` of family ``family`` (seeded, legal, not over)."""
    _, strong_pieces, strong_pawns, weak_pieces, weak_pawns, bishops, _ = SUITE_FAMILIES[family]
    seed = SUITE_SEED_BASE + family * 1000 + index
    rng = random.Random(seed)
    while True:
        board = chess.Board(None)
        squares = rng.sample(range(64), 2 + len(strong_pieces) + len(weak_pieces) + strong_pawns + weak_pawns)
        it = iter(squares)
        board.set_piece_at(next(it), chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(next(it), chess.Piece(chess.KING, chess.BLACK))
        placed = []
        for letter in strong_pieces:
            sq = next(it)
            placed.append(sq)
            board.set_piece_at(sq, chess.Piece(_PIECE_LETTER[letter], chess.WHITE))
        for letter in weak_pieces:
            board.set_piece_at(next(it), chess.Piece(_PIECE_LETTER[letter], chess.BLACK))
        ok = True
        for _ in range(strong_pawns):  # White pawn on ranks 2 to 6
            sq = next(it)
            ok = ok and 1 <= (sq >> 3) <= 5
            board.set_piece_at(sq, chess.Piece(chess.PAWN, chess.WHITE))
        for _ in range(weak_pawns):  # Black pawn on ranks 3 to 7
            sq = next(it)
            ok = ok and 2 <= (sq >> 3) <= 6
            board.set_piece_at(sq, chess.Piece(chess.PAWN, chess.BLACK))
        if bishops is not None:
            same = _square_colour(placed[0]) == _square_colour(placed[1])
            ok = ok and (same == (bishops == "same"))
        board.turn = chess.WHITE if not (seed >> 1) & 1 else chess.BLACK
        if not ok or not board.is_valid() or board.outcome() is not None:
            continue
        break
    if seed % 2:
        board = board.mirror()
    return board.fen(), (chess.BLACK if seed % 2 else chess.WHITE)


def suite_positions() -> list[dict]:
    out = []
    for fi, fam in enumerate(SUITE_FAMILIES):
        for index in range(fam[6]):
            fen, strong = suite_position(fi, index)
            out.append({"family": fam[0], "family_index": fi, "index": index, "fen": fen,
                        "strong": "white" if strong == chess.WHITE else "black"})
    return out


def play_suite_game(
    fen: str, strong: bool, version: str, depth: int, defender: str, seed: int = 0,
    max_plies: int = DEFAULT_MAX_PLIES,
) -> dict:
    """One cell: the strong side (``version`` evaluation, fixed depth) against ``defender``."""
    board = chess.Board(fen)
    player = EnginePlayer(depth=depth, evaluate=EVALUATIONS[version])
    while True:
        end = _natural_end(board, max_plies)
        if end is not None:
            result, termination = end
            break
        if board.turn == strong:
            move = player.choose_move(board.copy())
            if move not in board.legal_moves:  # the arena would forfeit this; here it is a bug
                raise RuntimeError(f"illegal move {move.uci()} in {board.fen()}")
        else:
            move = defender_choose(defender, board, seed, depth)
        board.push(move)
    if result == "1/2-1/2":
        score = 0.5
    else:
        score = 1.0 if (result == "1-0") == (strong == chess.WHITE) else 0.0
    return {"score": score, "termination": termination, "plies": len(board.move_stack)}


def _suite_task(task: tuple) -> dict:
    family_index, index, fen, strong_name, version, depth, defender = task
    strong = chess.WHITE if strong_name == "white" else chess.BLACK
    seed = SUITE_SEED_BASE + family_index * 1000 + index
    res = play_suite_game(fen, strong, version, depth, defender, seed)
    return {"family_index": family_index, "index": index, "version": version, "depth": depth,
            "defender": defender, **res}


def run_suite(
    scratch: Path, versions, depths=SUITE_DEPTHS, defenders=SUITE_DEFENDERS, workers: int = 3,
    families: list[int] | None = None, tag: str = "suite",
) -> None:
    """Play every missing cell and append it to ``scratch/<tag>.jsonl`` (resumable)."""
    path = scratch / f"{tag}.jsonl"
    done = set()
    if path.exists():
        for line in path.read_text().splitlines():
            r = json.loads(line)
            done.add((r["family_index"], r["index"], r["version"], r["depth"], r["defender"]))
    tasks = []
    for pos in suite_positions():
        if families is not None and pos["family_index"] not in families:
            continue
        for depth in depths:
            for defender in defenders:
                for version in versions:
                    key = (pos["family_index"], pos["index"], version, depth, defender)
                    if key not in done:
                        tasks.append((pos["family_index"], pos["index"], pos["fen"], pos["strong"],
                                      version, depth, defender))
    print(f"suite: {len(tasks)} cells to play, {len(done)} already done", flush=True)
    t0 = time.time()
    with concurrent.futures.ProcessPoolExecutor(max_workers=min(workers, 3)) as pool, path.open("a") as fh:
        for n, rec in enumerate(pool.map(_suite_task, tasks, chunksize=4), 1):
            fh.write(json.dumps(rec) + "\n")
            fh.flush()
            if n % 200 == 0:
                print(f"suite: {n}/{len(tasks)} cells, {time.time() - t0:.0f}s", flush=True)


def analyse_suite(records: list[dict], version: str, baseline: str = "classic") -> dict:
    """Worse / better / same of ``version`` against ``baseline``, by cell and by position."""
    positions = suite_positions()
    by_key = {(r["family_index"], r["index"], r["version"], r["depth"], r["defender"]): r for r in records}
    cells = []
    for pos in positions:
        for depth in SUITE_DEPTHS:
            for defender in SUITE_DEFENDERS:
                a = by_key.get((pos["family_index"], pos["index"], baseline, depth, defender))
                b = by_key.get((pos["family_index"], pos["index"], version, depth, defender))
                if a is None or b is None:
                    continue
                verdict = "worse" if b["score"] < a["score"] else "better" if b["score"] > a["score"] else "same"
                cells.append({**pos, "depth": depth, "defender": defender, "verdict": verdict,
                              "baseline_score": a["score"], "score": b["score"],
                              "baseline_end": a["termination"], "end": b["termination"]})

    def tally(rows: list[dict]) -> dict:
        t = {"cells": len(rows), "worse": 0, "better": 0, "same": 0}
        for r in rows:
            t[r["verdict"]] += 1
        positions_seen: dict[tuple, set] = {}
        for r in rows:
            positions_seen.setdefault((r["family_index"], r["index"]), set()).add(r["verdict"])
        t["positions"] = len(positions_seen)
        t["positions_worse"] = sum("worse" in v for v in positions_seen.values())
        t["positions_better"] = sum("worse" not in v and "better" in v for v in positions_seen.values())
        t["positions_same"] = t["positions"] - t["positions_worse"] - t["positions_better"]
        return t

    out: dict = {"version": version, "baseline": baseline, "total": tally(cells), "by_family": {},
                 "by_depth": {}, "by_defender": {}}
    for fam in SUITE_FAMILIES:
        rows = [c for c in cells if c["family"] == fam[0]]
        if rows:
            out["by_family"][fam[0]] = tally(rows)
    for depth in SUITE_DEPTHS:
        rows = [c for c in cells if c["depth"] == depth]
        if rows:
            out["by_depth"][str(depth)] = tally(rows)
    for defender in SUITE_DEFENDERS:
        rows = [c for c in cells if c["defender"] == defender]
        if rows:
            out["by_defender"][defender] = tally(rows)
    out["worse_cells"] = [
        {k: c[k] for k in ("family", "fen", "strong", "depth", "defender", "baseline_score", "score",
                           "baseline_end", "end")}
        for c in cells if c["verdict"] == "worse"
    ]
    return out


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

    def elo(score: float) -> float | None:
        # A score of 0 or 1 (or an interval end beyond them) is an unmeasured end:
        # ``None``, as in ``chessbot.arena.elo``, not a clamped stand-in.
        return None if score <= 0.0 or score >= 1.0 else score_to_elo(score)

    return {
        "openings": n,
        "mean_score": round(mean, 4),
        "score_interval": [round(lo, 4), round(hi, 4)],
        "elo": _round1(elo(mean)),
        "elo_interval": [_round1(elo(lo)), _round1(elo(hi))],
        "per_opening_scores": [round(m, 3) for m in means],
    }


def _fmt_point(point: float | None, low: float | None, high: float | None) -> str:
    """Signed Elo; an unmeasured point reads ``> low``, ``< high`` or ``undetermined``."""
    if point is not None:
        return f"{point:+}"
    if high is None and low is not None:
        return f"> {low:+}"
    if low is None and high is not None:
        return f"< {high:+}"
    return "undetermined"


def _fmt_interval(low: float | None, high: float | None) -> str:
    """``[lo, hi]``; an unmeasured end (``None``) is open: ``(-inf, hi]`` or ``[lo, +inf)``."""
    left, right = ("(" if low is None else "["), (")" if high is None else "]")
    return f"{left}{'-inf' if low is None else format(low, '+')}, {'+inf' if high is None else format(high, '+')}{right}"


def _fmt_match_elo(m: dict) -> str:
    """The four Elo cells of a match row: arena, arena 95%, paired, paired 95%."""
    lo, hi = m["arena_interval"]
    plo, phi = m["paired"]["elo_interval"]
    return (
        f"{_fmt_point(m['arena_elo'], lo, hi)} | {_fmt_interval(lo, hi)} | "
        f"{_fmt_point(m['paired']['elo'], plo, phi)} | {_fmt_interval(plo, phi)}"
    )


def _round1(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def analyse_match(games: list[GameResult], a: str, b: str, max_plies: int) -> dict:
    match = MatchResult(a, b, tuple(games), max_plies)
    w, d, l = match.record()
    est = match.elo()
    out = {
        "a": a, "b": b, "games": len(games), "a_wins": w, "draws": d, "a_losses": l,
        "score": round((w + d / 2) / len(games), 4),
        "arena_elo": _round1(est.elo), "arena_interval": [_round1(est.low), _round1(est.high)],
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
    # ``None`` is an open end (a sweep or a 0% score): it is never entirely above or below zero.
    # An open point estimate is non-negative only when the sweep is in A's favour (open top end).
    point_not_negative = hi is None if point is None else point >= 0
    if lo is not None and lo > 0:
        verdict, reason = "ship", "the 95% interval is entirely above zero"
    elif hi is not None and hi < 0:
        verdict, reason = "do not ship", "the 95% interval is entirely below zero"
    elif point_not_negative and clearly:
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
            f"| {m['a_wins']} | {m['draws']} | {m['a_losses']} | {m['score']} | {_fmt_match_elo(m)} |",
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
                f"| {key[-1]} | {m['a_wins']} | {m['draws']} | {m['a_losses']} | {m['score']} | {_fmt_match_elo(m)} | "
                f"{len(m['forfeits'])} | "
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


# ------------------------------------------------- summary for issue #53 (results/mop-up-v2)
V1_SUMMARY = Path(__file__).resolve().parents[1] / "results" / "mop-up-v1" / "summary.json"


def _v1_match(key: str) -> dict | None:
    """The stored first-version match of the same name (read from results/mop-up-v1, never written)."""
    if not V1_SUMMARY.exists():
        return None
    data = json.loads(V1_SUMMARY.read_text())
    if key.startswith("match_d"):
        return data.get("supplementary_equal_depth", {}).get(key)
    return data.get(key)


def compare_with_v1(new: dict, old: dict | None) -> dict:
    """Per-opening comparison of the fixed term with the first version, both against classic.

    Also the cross-check that the changed-pair bookkeeping is complete: the sum over changed
    pairs of (pair score - 1) must equal the points scored minus half the games.
    """
    out: dict = {}
    pts = new["a_wins"] + new["draws"] / 2
    pair_sum = sum(c["mopup_pair_score_of_2"] - 1 for c in new["changed_pairs"])
    out["crosscheck_changed_pairs_sum_equals_points_minus_half_games"] = {
        "sum_over_changed_pairs_of_pair_score_minus_1": pair_sum,
        "points_minus_half_games": pts - new["games"] / 2,
        "holds": abs(pair_sum - (pts - new["games"] / 2)) < 1e-9,
    }
    if old is None:
        return out
    a = new["paired"]["per_opening_scores"]
    b = old["paired"]["per_opening_scores"]
    diff = [{"opening_index": i, "v1_score": y, "fixed_score": x,
             "favours": "fixed" if x > y else "v1"} for i, (x, y) in enumerate(zip(a, b)) if abs(x - y) > 1e-9]
    out["openings_where_fixed_and_v1_scores_differ"] = diff
    out["v1_changed_pairs_favouring_mopup"] = old.get("changed_pairs_favouring_mopup")
    out["v1_changed_pairs_favouring_classic"] = old.get("changed_pairs_favouring_classic")
    return out


def conversion_totals(rows: list[dict]) -> list[dict]:
    """Pool a conversion table over its defenders: mated / positions per (endgame, depth, evaluation)."""
    pooled: dict[tuple, list[int]] = {}
    for r in rows:
        t = pooled.setdefault((r["endgame"], r["depth"], r["evaluation"]), [0, 0])
        t[0] += r["mated"]
        t[1] += r["positions"]
    return [{"endgame": e, "depth": d, "evaluation": k, "mated": m, "positions": n}
            for (e, d, k), (m, n) in pooled.items()]


def summarize_v2(scratch: Path, out: Path) -> None:
    summary: dict = {
        "note": (
            "Issue #53. Elo is relative to these matches only. Both sides use the same search; only the evaluation differs. "
            "'v1' is the first version of the term (issue #43), 'fixed' the term in this branch, 'classic' the default evaluation."
        ),
    }
    records = []
    path = scratch / "suite.jsonl"
    if path.exists():
        records = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        summary["suite"] = {
            "definition": "cell = (position, depth, defender); strong side plays the whole game; score 1/0.5/0; "
                          "worse = lower score than classic from the same cell; a position is worse if any cell is.",
            "depths": list(SUITE_DEPTHS), "defenders": list(SUITE_DEFENDERS),
            "families": [{"name": f[0], "positions": f[6]} for f in SUITE_FAMILIES],
            "v1": analyse_suite(records, "mopup_v1"), "fixed": analyse_suite(records, "mopup"),
        }
    for depth in (2, 3):
        games = load_games(scratch / f"games-d{depth}.jsonl")
        if games:
            m = analyse_match(games, f"mopup-d{depth}", f"classic-d{depth}", DEFAULT_MAX_PLIES)
            m["against_v1"] = compare_with_v1(m, _v1_match(f"match_d{depth}"))
            summary.setdefault("matches", {})[f"equal_depth_{depth}"] = m
    games = load_games(scratch / "games-n5000.jsonl")
    if games:
        m = analyse_match(games, "mopup-n5000", "classic-n5000", DEFAULT_MAX_PLIES)
        m["against_v1"] = compare_with_v1(m, _v1_match("match_n5000"))
        summary.setdefault("matches", {})["nodes_5000"] = m
    for name in ("conversion", "speed", "meta"):
        p = scratch / f"{name}.json"
        if p.exists():
            summary[name] = json.loads(p.read_text())
    if "conversion" in summary:
        summary["conversion_pooled_over_defenders"] = conversion_totals(summary["conversion"])
    limitations = scratch / "limitations.json"
    summary["known_limitations"] = json.loads(limitations.read_text()) if limitations.exists() else []
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    (out / "summary.md").write_text(markdown_v2(summary) + "\n")


def _tally_row(label: str, t: dict) -> str:
    return (f"| {label} | {t['cells']} | {t['worse']} / {t['better']} / {t['same']} | {t['positions']} | "
            f"{t['positions_worse']} / {t['positions_better']} / {t['positions_same']} |")


def markdown_v2(summary: dict) -> str:
    lines = ["# Mop-up term, mating-material gate (issue #53)", "", summary["note"], ""]
    suite = summary.get("suite")
    if suite:
        lines += ["## Never-worse suite", "", suite["definition"], "",
                  f"Depths {suite['depths']}, defenders {suite['defenders']}. Counts are worse / better / same.", ""]
        for key, label in (("v1", "first version (before)"), ("fixed", "fixed term (after)")):
            r = suite[key]
            lines += [f"### {label}", "",
                      "| set | cells | cells worse / better / same | positions | positions worse / better / same |",
                      "|---|---|---|---|---|", _tally_row("**all**", r["total"])]
            for name, t in r["by_family"].items():
                lines.append(_tally_row(name, t))
            for name, t in r["by_depth"].items():
                lines.append(_tally_row(f"depth {name}", t))
            for name, t in r["by_defender"].items():
                lines.append(_tally_row(f"defender {name}", t))
            lines.append("")
            if r["worse_cells"]:
                lines += [f"Cells where the {label} scored lower than classic ({len(r['worse_cells'])}):", "",
                          "| family | FEN | strong | depth | defender | classic | term | classic ended | term ended |",
                          "|---|---|---|---|---|---|---|---|---|"]
                for c in r["worse_cells"]:
                    lines.append(f"| {c['family']} | `{c['fen']}` | {c['strong']} | {c['depth']} | {c['defender']} | "
                                 f"{c['baseline_score']} | {c['score']} | {c['baseline_end']} | {c['end']} |")
                lines.append("")
    for key, m in summary.get("matches", {}).items():
        lines += [
            f"## Match {key}: {m['a']} vs {m['b']} ({m['games']} games)", "",
            "| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions |",
            "|---|---|---|---|---|---|---|---|---|",
            f"| {m['a_wins']} | {m['draws']} | {m['a_losses']} | {m['score']} | {_fmt_match_elo(m)} | {len(m['forfeits'])} |",
            "", f"Terminations: {m['terminations']}", "", f"Reach of the term: {m['term_reach']}", "",
            f"Opening pairs whose result changed: {len(m['changed_pairs'])} "
            f"({m['changed_pairs_favouring_mopup']} favour the fixed term, {m['changed_pairs_favouring_classic']} favour classic).", "",
        ]
        if m["changed_pairs"]:
            lines += ["| opening | fixed as White | classic as White | pair score of fixed (of 2) | favours |", "|---|---|---|---|---|"]
            for c in m["changed_pairs"]:
                x, y = c["mopup_as_white"], c["classic_as_white"]
                lines.append(f"| {c['opening_index']} | {x['result']} {x['ended']} ({x['plies']} plies) | "
                             f"{y['result']} {y['ended']} ({y['plies']} plies) | {c['mopup_pair_score_of_2']} | {c['favours']} |")
            lines.append("")
        cc = m["against_v1"]["crosscheck_changed_pairs_sum_equals_points_minus_half_games"]
        lines += [f"Cross-check (sum over changed pairs of pair score - 1 equals points - games/2): {cc}", ""]
        diff = m["against_v1"].get("openings_where_fixed_and_v1_scores_differ")
        if diff is not None:
            lines += [f"Openings where the fixed term and the first version scored differently against classic: {len(diff)}", ""]
            if diff:
                lines += ["| opening | first version | fixed term | better version |", "|---|---|---|---|"]
                lines += [f"| {d['opening_index']} | {d['v1_score']} | {d['fixed_score']} | {d['favours']} |" for d in diff]
                lines.append("")
    if "conversion" in summary:
        lines += ["## Endgame conversion (strong side mates within the fifty-move rule)", "",
                  "| endgame | depth | defender | evaluation | mated | mean half-moves | failures |", "|---|---|---|---|---|---|---|"]
        for r in summary["conversion"]:
            lines.append(f"| {r['endgame']} | {r['depth']} | {r['defender']} | {r['evaluation']} | "
                         f"{r['mated']}/{r['positions']} | {r['mean_halfmoves_to_mate']} | {r['failures']} |")
        lines += ["", "Pooled over the defenders:", "", "| endgame | depth | evaluation | mated |", "|---|---|---|---|"]
        for r in summary["conversion_pooled_over_defenders"]:
            lines.append(f"| {r['endgame']} | {r['depth']} | {r['evaluation']} | {r['mated']}/{r['positions']} |")
        lines.append("")
    if "speed" in summary:
        lines += ["## Speed", "", "```", json.dumps(summary["speed"], indent=1), "```", ""]
    if summary.get("known_limitations"):
        lines += ["## Known limitations", ""] + [f"- {t}" for t in summary["known_limitations"]] + [""]
    if "meta" in summary:
        lines += ["## Provenance", "", "```", json.dumps(summary["meta"], indent=1), "```", ""]
    return "\n".join(lines)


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
    su = sub.add_parser("suite", help="never-worse suite (issue #53): play the missing cells")
    su.add_argument("--scratch", required=True)
    su.add_argument("--versions", default="classic,mopup", help="comma-separated: classic, mopup, mopup_v1")
    su.add_argument("--workers", type=int, default=3)
    su.add_argument("--depths", default=",".join(map(str, SUITE_DEPTHS)))
    su.add_argument("--families", help="comma-separated family indices (default: all)")
    ss = sub.add_parser("suite-summary", help="worse/better/same of each version against classic")
    ss.add_argument("--scratch", required=True)
    ss.add_argument("--versions", default="mopup_v1,mopup")
    ss.add_argument("--out")
    cd = sub.add_parser("conversion-defenders", help="conversion table with the extended defender set")
    cd.add_argument("--out", required=True)
    cd.add_argument("--kinds", default="classic,mopup")
    cd.add_argument("--count", type=int, default=24)
    cd.add_argument("--seed-base", type=int, default=1000)
    s2 = sub.add_parser("summarize-v2", help="issue #53 summary (results/mop-up-v2)")
    s2.add_argument("--scratch", required=True)
    s2.add_argument("--out", required=True)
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
    elif args.cmd == "suite":
        scratch = Path(args.scratch)
        scratch.mkdir(parents=True, exist_ok=True)
        fams = [int(x) for x in args.families.split(",")] if args.families else None
        run_suite(scratch, args.versions.split(","), tuple(int(x) for x in args.depths.split(",")),
                  workers=args.workers, families=fams)
    elif args.cmd == "suite-summary":
        path = Path(args.scratch) / "suite.jsonl"
        records = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        res = {v: analyse_suite(records, v) for v in args.versions.split(",")}
        print(json.dumps({v: {"total": r["total"], "by_defender": r["by_defender"]} for v, r in res.items()}, indent=1))
        if args.out:
            Path(args.out).write_text(json.dumps(res, indent=1))
    elif args.cmd == "conversion-defenders":
        rows = conversion_table(
            count=args.count, seed_base=args.seed_base,
            defenders=("random", "edge", "mobility", "engine2", "engineD"), kinds=tuple(args.kinds.split(",")),
        )
        Path(args.out).write_text(json.dumps(rows, indent=1))
    elif args.cmd == "summarize-v2":
        summarize_v2(Path(args.scratch), Path(args.out))
    elif args.cmd == "ladder-gate":
        res = ladder_gate_check(Path(args.pgn))
        Path(args.out).write_text(json.dumps(res, indent=1))
        print(json.dumps(res, indent=1))
    else:
        summarize(Path(args.scratch), Path(args.out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

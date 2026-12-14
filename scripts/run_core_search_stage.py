"""Measurements for the stages of the compiled core's search package (issue #109).

Shared by the stages: every subcommand takes option sets as comma separated words
(``-`` for none, ``selective``, ``see``, ``delta``) that core/tools/qs_check.cpp maps
onto ``SearchOptions``. Nothing here plays games (``scripts/run_test.py`` does).

    uv run python scripts/run_core_search_stage.py see        --out results/core-search/stage-1
    uv run python scripts/run_core_search_stage.py identity   --base BASE_SEARCH_CHECK --out ...
    uv run python scripts/run_core_search_stage.py nodes      --out ...
    uv run python scripts/run_core_search_stage.py tactics    --out ...
    uv run python scripts/run_core_search_stage.py speed      --out ...

``see`` checks core/see.hpp against two brute-force exchange searches. ``identity``
proves that with the options off the search is the one built from ``main``: move,
score, depth and node count, search for search, against a ``search_check`` binary
built from ``origin/main`` (``--base``). ``nodes`` reports nodes to finish depths 2 to 8
and the depth completed in 20,000 and 200,000 nodes. ``tactics`` reports forced mates
found at 20,000 nodes and a fixed-depth score comparison. ``speed`` measures throughput,
interleaved. All positions are seeded; the seeds are recorded in the output.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import shutil
import statistics
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = REPO_ROOT / "results" / "core-search" / "stage-1"

# Seeds of the stage 1 position sets. Written down before any result was looked at.
SEE_SEED = 1090001
NODES_SEED = 1090002
MATE_SEED = 1090003
IDENTITY_SEED = 1090004
SPEED_SEED = 1090005

# The values core/see.hpp uses.
SEE_VALUE = {chess.PAWN: 100, chess.KNIGHT: 300, chess.BISHOP: 300, chess.ROOK: 500,
             chess.QUEEN: 900, chess.KING: 20_000}


def build_tool(output: Path, extra_flags: str = "") -> Path:
    """Compile core/tools/qs_check.cpp (extra flags such as sanitizers are optional)."""
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        raise SystemExit(f"C++ compiler {compiler!r} is unavailable (set CXX)")
    env = dict(os.environ)
    if extra_flags:
        env["CORE_EXTRA_FLAGS"] = extra_flags
    run = subprocess.run(["sh", "core/tools/build_qs_check.sh", str(output)], cwd=REPO_ROOT,
                         env=env, capture_output=True, text=True, timeout=600)
    if run.returncode != 0:
        raise RuntimeError(run.stdout + run.stderr)
    return output


def run_tool(binary: Path, args: list[str], lines: list[str]) -> list[str]:
    run = subprocess.run([str(binary), *args], input="\n".join(lines) + "\n", capture_output=True,
                         text=True, timeout=7200)
    if run.returncode != 0:
        raise RuntimeError(run.stderr)
    return run.stdout.splitlines()


# ------------------------------------------------------------------------ positions
def _playout(rng: random.Random, plies: int) -> chess.Board:
    board = chess.Board()
    for _ in range(plies):
        moves = list(board.legal_moves)
        if not moves:
            break
        pool = [m for m in moves if board.is_capture(m)] if rng.random() < 0.35 else moves
        board.push(rng.choice(pool or moves))
    return board


def _playout_fens(seed: int, count: int) -> list[str]:
    """Seeded positions after a capture-leaning random playout that are not over."""
    rng = random.Random(seed)
    fens: list[str] = []
    while len(fens) < count:
        board = _playout(rng, rng.randint(6, 90))
        if board.is_valid() and any(board.legal_moves):
            fens.append(board.fen())
    return fens


def _soup(rng: random.Random) -> chess.Board:
    """Pieces thrown on the board: many attackers on one square, x-rays and pins."""
    while True:
        board = chess.Board(None)
        squares = rng.sample(chess.SQUARES, rng.randint(8, 22))
        board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
        weights = [(chess.PAWN, 5), (chess.KNIGHT, 2), (chess.BISHOP, 2), (chess.ROOK, 3), (chess.QUEEN, 2)]
        kinds = [k for k, w in weights for _ in range(w)]
        for square in squares[2:]:
            kind = rng.choice(kinds)
            if kind == chess.PAWN and chess.square_rank(square) in (0, 7):
                kind = chess.KNIGHT
            board.set_piece_at(square, chess.Piece(kind, rng.random() < 0.5))
        board.turn = rng.random() < 0.5
        if rng.random() < 0.15:  # an en passant chance for the side to move
            file_ = rng.randrange(8)
            neighbours = [f for f in (file_ - 1, file_ + 1) if 0 <= f <= 7]
            mine, theirs = (4, 5) if board.turn == chess.WHITE else (3, 2)
            for square in (chess.square(file_, mine), chess.square(file_, theirs),
                           chess.square(file_, theirs + (1 if board.turn == chess.WHITE else -1))):
                board.remove_piece_at(square)
            board.set_piece_at(chess.square(file_, mine), chess.Piece(chess.PAWN, not board.turn))
            board.set_piece_at(chess.square(rng.choice(neighbours), mine), chess.Piece(chess.PAWN, board.turn))
            board.ep_square = chess.square(file_, theirs)
        if board.is_valid() and any(board.legal_moves):
            return board


def see_positions(seed: int, count: int) -> list[str]:
    """``count`` seeded positions, each with at least one legal capture."""
    rng = random.Random(seed)
    fens: list[str] = []
    while len(fens) < count:
        board = _playout(rng, rng.randint(4, 120)) if rng.random() < 0.5 else _soup(rng)
        if board.is_valid() and any(board.is_capture(m) for m in board.legal_moves):
            fens.append(board.fen())
    return fens


# ------------------------------------------------------------------- brute-force SEE
def _gain(board: chess.Board, move: chess.Move) -> int:
    if board.is_en_passant(move):
        taken = chess.PAWN
    else:
        piece = board.piece_at(move.to_square)
        taken = piece.piece_type if piece else None
    value = SEE_VALUE[taken] if taken else 0
    if move.promotion:
        value += SEE_VALUE[move.promotion] - SEE_VALUE[chess.PAWN]
    return value


def _best_exchange(board: chess.Board, square: int, legal: bool, memo: dict) -> int:
    """What the side to move nets by capturing on ``square`` (it may also stop): at least 0."""
    key = (board.board_fen(), board.turn, legal)
    if key in memo:
        return memo[key]
    best = 0
    moves = (board.generate_legal_moves(to_mask=chess.BB_SQUARES[square]) if legal
             else board.generate_pseudo_legal_moves(to_mask=chess.BB_SQUARES[square]))
    for move in list(moves):
        if not board.is_capture(move):
            continue
        gain = _gain(board, move)
        taken = board.piece_at(move.to_square)
        if taken is not None and taken.piece_type == chess.KING:
            value = gain  # the game would be over; unreachable for a legal first move
        else:
            board.push(move)
            value = gain - _best_exchange(board, square, legal, memo)
            board.pop()
        best = max(best, value)
    memo[key] = best
    return best


def brute_force_see(board: chess.Board, move: chess.Move, legal: bool) -> int:
    """The exchange on the target square by exhaustive search.

    Both sides capture on the square with any of their pieces in any order, or stop; the
    first capture is forced; every promotion is tried. ``legal=True`` uses the legal moves
    of each position (pins, checks and the king rules of the real game), ``legal=False``
    the pseudo-legal moves, which is the model core/see.hpp implements (x-rays yes, pins
    no; a king may capture into an attacked square but then loses to the recapture)."""
    gain = _gain(board, move)
    board.push(move)
    try:
        return gain - _best_exchange(board, move.to_square, legal, {})
    finally:
        board.pop()


def _see_chunk(args: tuple[list[str], list[str]]) -> dict:
    fens, answers = args
    pseudo_bad, legal_bad, captures = [], [], 0
    flips = negative = 0
    for fen, answer in zip(fens, answers):
        board = chess.Board(fen)
        fields = answer.split("\t")[1:]
        legal_captures = [m for m in board.legal_moves if board.is_capture(m)]
        listed = {f.split(":")[0]: int(f.split(":")[1]) for f in fields}
        assert sorted(listed) == sorted(m.uci() for m in legal_captures), fen
        for move in legal_captures:
            captures += 1
            engine = listed[move.uci()]
            pseudo = brute_force_see(board, move, legal=False)
            exact = brute_force_see(board, move, legal=True)
            if engine != pseudo:
                pseudo_bad.append({"fen": fen, "move": move.uci(), "see": engine, "pseudo_legal": pseudo})
            if engine != exact:
                legal_bad.append({"fen": fen, "move": move.uci(), "see": engine, "legal": exact})
                flips += (engine < 0) != (exact < 0)
            negative += engine < 0
    return {"captures": captures, "pseudo_bad": pseudo_bad, "legal_bad": legal_bad, "flips": flips,
            "negative": negative}


def see_report(binary: Path, positions: int = 20_000, seed: int = SEE_SEED, workers: int = 2) -> dict:
    fens = see_positions(seed, positions)
    answers = run_tool(binary, ["--see"], fens)
    assert len(answers) == len(fens)
    size = 250
    chunks = [(fens[i:i + size], answers[i:i + size]) for i in range(0, len(fens), size)]
    if workers > 1:
        with ProcessPoolExecutor(workers) as pool:
            parts = list(pool.map(_see_chunk, chunks))
    else:
        parts = [_see_chunk(c) for c in chunks]
    captures = sum(p["captures"] for p in parts)
    pseudo_bad = [x for p in parts for x in p["pseudo_bad"]]
    legal_bad = [x for p in parts for x in p["legal_bad"]]
    return {
        "seed": seed, "positions": len(fens), "captures": captures,
        "positions_sha256": hashlib.sha256("\n".join(fens).encode()).hexdigest(),
        "pseudo_legal_disagreements": len(pseudo_bad),
        "pseudo_legal_disagreement_rate": len(pseudo_bad) / captures,
        "legal_disagreements": len(legal_bad),
        "legal_disagreement_rate": len(legal_bad) / captures,
        "captures_with_negative_see": sum(p["negative"] for p in parts),
        "legal_disagreements_that_flip_the_prune_decision": sum(p["flips"] for p in parts),
        "first_pseudo_legal_disagreements": pseudo_bad[:5],
        "first_legal_disagreements": legal_bad[:5],
    }


# ------------------------------------------------------------------------ identity
def identity_cases() -> list[dict]:
    """The 2,700 searches of the selective parity step (seed 7401) and more of the same
    kinds at larger node budgets (seed IDENTITY_SEED): in check, near mate, ordinary."""
    from scripts import run_core_selective as sel

    cases = sel.generate(selective=True) + sel.generate(selective=False)
    rng = random.Random(IDENTITY_SEED)
    for i in range(900):
        kind = ("general", "in-check", "mate")[i % 3]
        if kind == "general":
            board = _playout(rng, rng.randint(0, 100))
            fen = board.fen() if sel._live(board) else chess.STARTING_FEN
        elif kind == "in-check":
            fen = sel._in_check_position(rng)
        else:
            fen = sel._mate_position(rng)
        nodes = rng.choice([500, 3000, 20_000, 60_000])
        depth = rng.choice([0, 0, 4, 6, 7])
        cases.append(sel._case(f"extra-{kind}", rng.random() < 0.7, fen, [], depth, nodes))
    return cases


def identity_report(base: Path, current: Path, tool: Path) -> dict:
    """The search_check of ``main`` against this branch's, and against qs_check with every
    new option off: move, score, depth and node count must all be equal."""
    from scripts import run_core_selective as sel

    cases = identity_cases()
    old = sel.cpp_results(base, cases)
    new = sel.cpp_results(current, cases)
    classic = [i for i, c in enumerate(cases) if c.get("evaluator", "classic") == "classic"]
    lines = [f"{'selective' if cases[i]['selective'] else '-'}\t{cases[i]['depth']}\t{cases[i]['nodes']}"
             f"\t{cases[i]['fen']}\t{' '.join(cases[i]['moves'])}" for i in classic]
    via_tool = [line.split() for line in run_tool(tool, ["--batch"], lines)]
    tool_bad = [i for i, row in zip(classic, via_tool)
                if [row[0], int(row[1]), int(row[2]), int(row[3])] != old[i]]
    bad = sel.compare(cases, old, new)
    boards = []
    for c in cases:
        board = chess.Board(c["fen"])
        for uci in c["moves"]:
            board.push_uci(uci)
        boards.append(board)
    return {
        "searches": len(cases),
        "cases_sha256": sel.digest(cases),
        "compared": ["move", "score", "depth", "nodes"],
        "main_vs_branch_search_check_mismatches": len(bad),
        "main_search_check_vs_qs_check_options_off_mismatches": len(tool_bad),
        "qs_check_searches": len(classic),
        "root_in_check": sum(b.is_check() for b in boards),
        "mate_scores": sum(abs(r[1]) > 30_000 - 128 for r in old),
        "stopped_by_node_budget": sum(bool(c["nodes"]) and r[3] >= c["nodes"] for c, r in zip(cases, old)),
        "selective_on": sum(bool(c["selective"]) for c in cases),
        "node_budgets": sorted({c["nodes"] for c in cases if c["nodes"]}),
        "depth_limits": sorted({c["depth"] for c in cases if c["depth"]}),
        "total_nodes": sum(r[3] for r in old),
        "first_mismatches": bad[:5],
    }


# ------------------------------------------------------------------- measured set
def _batch(tool: Path, options: str, depth: int, nodes: int, fens: list[str]) -> list[list]:
    lines = [f"{options}\t{depth}\t{nodes}\t{fen}\t" for fen in fens]
    rows = []
    for line in run_tool(tool, ["--batch"], lines):
        move, score, completed, spent = line.split()
        rows.append([move, int(score), int(completed), int(spent)])
    return rows


def middlegame_positions(tool: Path, count: int = 240, seed: int = NODES_SEED) -> list[str]:
    """Seeded ordinary positions: a line of the 5,120-opening test set, then 6 to 24 more
    plies, each the engine's own depth-2 move (options off) or, one time in three, a seeded
    legal move for variety. Games that end are dropped."""
    from chessbot.arena.openings_large import select_openings

    rng = random.Random(seed)
    boards, wanted = [], []
    for line in select_openings(count + count // 4, seed):
        board = chess.Board()
        for uci in line:
            board.push_uci(uci)
        boards.append(board)
        wanted.append(rng.randint(6, 24))
    for ply in range(max(wanted)):
        active = [i for i, b in enumerate(boards) if ply < wanted[i] and any(b.legal_moves)]
        if not active:
            break
        rows = _batch(tool, "selective", 2, 0, [boards[i].fen() for i in active])
        for i, row in zip(active, rows):
            board = boards[i]
            if rng.random() < 1 / 3:
                board.push(rng.choice(list(board.legal_moves)))
            else:
                board.push_uci(row[0])
    fens = [b.fen() for b in boards if any(b.legal_moves) and not b.is_game_over(claim_draw=False)]
    return fens[:count]


def _median(values: list[float]) -> float:
    return float(statistics.median(values))


def _config_runs(job: tuple) -> dict:
    tool, name, fens, depths, budgets = job
    nodes, scores, reached = {}, {}, {}
    for depth in depths:
        rows = _batch(Path(tool), name, depth, 0, fens)
        nodes[depth] = [r[3] for r in rows]
        scores[depth] = [[r[0], r[1]] for r in rows]
    for budget in budgets:
        reached[budget] = [r[2] for r in _batch(Path(tool), name, 0, budget, fens)]
    return {"nodes": nodes, "scores": scores, "reached": reached}


def nodes_report(tool: Path, fens: list[str], configs: list[str], selective: bool,
                 depths: range, budgets: tuple[int, ...], workers: int = 2, base: str | None = None) -> dict:
    """Nodes to finish each depth, and the depth finished within each node budget. ``base``
    replaces the default base option set ("selective" or none) of every configuration."""
    base = ("selective" if selective else "") if base is None else base
    names = {c: ",".join(x for x in (base, c) if x and x != "-") or "-" for c in configs}
    jobs = [(str(tool), names[c], fens, list(depths), list(budgets)) for c in configs]
    with ProcessPoolExecutor(workers) as pool:
        runs = dict(zip(configs, pool.map(_config_runs, jobs)))
    first = configs[0]
    summary, depth_at = {}, {}
    for config in configs:
        summary[config] = {}
        for depth in depths:
            counts = runs[config]["nodes"][depth]
            ratios = [a / b for a, b in zip(counts, runs[first]["nodes"][depth])]
            summary[config][depth] = {
                "median_nodes": _median(counts),
                "mean_nodes": statistics.mean(counts),
                "median_ratio_to_" + first: _median(ratios),
                "positions_with_fewer_nodes": sum(r < 1 for r in ratios),
                "positions_with_more_nodes": sum(r > 1 for r in ratios),
            }
        depth_at[config] = {}
        for budget in budgets:
            reached = runs[config]["reached"][budget]
            depth_at[config][budget] = {"mean": statistics.mean(reached), "median": _median(reached),
                                        "histogram": {d: reached.count(d) for d in sorted(set(reached))}}
    return {"positions": len(fens), "selective": selective, "options": names, "nodes_to_depth": summary,
            "depth_within_budget": depth_at,
            "raw_nodes": {c: runs[c]["nodes"] for c in configs},
            "raw_move_score": {c: runs[c]["scores"] for c in configs}}


# ------------------------------------------------------------------------- tactics
MATE = 30_000
MATE_BOUND = MATE - 128


def mating_first_moves(board: chess.Board, moves: int) -> set[str]:
    """Every first move that forces checkmate within ``moves`` of our own moves (1 or 2),
    by exhaustive search with python-chess, independent of the engine."""

    def mate_in_one(b: chess.Board) -> bool:
        for move in list(b.legal_moves):
            b.push(move)
            mated = b.is_checkmate()
            b.pop()
            if mated:
                return True
        return False

    found = set()
    for move in list(board.legal_moves):
        board.push(move)
        if board.is_checkmate():
            found.add(move.uci())
        elif moves == 2 and not board.is_stalemate() and not board.is_insufficient_material():
            replies = list(board.legal_moves)
            ok = bool(replies)
            for reply in replies:
                board.push(reply)
                ok = ok and mate_in_one(board)
                board.pop()
                if not ok:
                    break
            if ok:
                found.add(move.uci())
        board.pop()
    return found


def _mate_candidates(rng: random.Random, count: int) -> list[str]:
    fens = []
    while len(fens) < count:
        board = _playout(rng, rng.randint(20, 110))
        if board.is_valid() and any(board.legal_moves) and not board.is_game_over():
            fens.append(board.fen())
    return fens


def build_mate_set(tool: Path, seed: int = MATE_SEED, candidates: int = 6000,
                   want_two: int = 120, want_three: int = 80) -> dict:
    """Forced-mate positions found by the engine's own deeper search with every option off
    and selective search off (depth 4 for mate in two, depth 6 for mate in three), the
    mates in two then proved independently with python-chess. Mates in three are labelled
    by the search alone."""
    rng = random.Random(seed)
    fens = _mate_candidates(rng, candidates)
    shallow = _batch(tool, "-", 4, 0, fens)
    two, rest = [], []
    for fen, row in zip(fens, shallow):
        if row[1] >= MATE - 3:  # mate in two or less is announced as 29997 or 29999
            if row[1] == MATE - 3:
                two.append(fen)
        elif -MATE_BOUND < row[1] and row[1] >= 400:
            rest.append(fen)
    proved, refuted = [], []
    for fen in two:
        firsts = mating_first_moves(chess.Board(fen), 2)
        (proved if firsts else refuted).append({"fen": fen, "mating_first_moves": sorted(firsts)})
    deep = _batch(tool, "-", 6, 0, rest)
    three = [fen for fen, row in zip(rest, deep) if row[1] == MATE - 5]
    return {
        "seed": seed, "candidates": candidates,
        "how": "seeded random playouts of 20 to 110 plies; the search with every option off and "
               "selective off found a forced mate (depth 4 for mate in 2, depth 6 for mate in 3 on "
               "positions it scored at least +400 at depth 4)",
        "engine_mate_in_two_claims": len(two),
        "mate_in_two_refuted_by_python_chess": len(refuted),
        "mate_in_two": proved[:want_two],
        "mate_in_three": three[:want_three],
        "mate_in_three_available": len(three),
        "mate_in_two_available": len(proved),
    }


def mate_report(tool: Path, mates: dict, budgets=(5_000, 20_000), configs=("-", "see", "delta", "see,delta"),
                selective_modes=(True, False)) -> dict:
    two = [(m["fen"], set(m["mating_first_moves"])) for m in mates["mate_in_two"]]
    three = list(mates["mate_in_three"])
    report = {}
    for selective in selective_modes:
        for config in configs:
            name = ",".join(x for x in ("selective" if selective else "", config) if x and x != "-") or "-"
            for budget in budgets:
                key = f"selective={'on' if selective else 'off'} options={config} nodes={budget}"
                rows2 = _batch(tool, name, 0, budget, [f for f, _ in two])
                found2 = sum(r[0] in firsts for r, (_, firsts) in zip(rows2, two))
                announced2 = sum(r[1] > MATE_BOUND for r in rows2)
                rows3 = _batch(tool, name, 0, budget, three)
                children = []
                for fen, row in zip(three, rows3):
                    board = chess.Board(fen)
                    board.push_uci(row[0])
                    children.append(board.fen())
                verdict = _batch(tool, "-", 6, 0, children)
                found3 = sum(v[1] <= -(MATE - 4) or chess.Board(c).is_checkmate()
                             for v, c in zip(verdict, children))
                report[key] = {"mate_in_two_found": found2, "mate_in_two_total": len(two),
                               "mate_in_two_score_announced": announced2,
                               "mate_in_three_found": found3, "mate_in_three_total": len(three),
                               "mate_in_three_score_announced": sum(r[1] > MATE_BOUND for r in rows3)}
    return report


def score_comparison(nodes: dict, configs: list[str]) -> dict:
    """Fixed-depth best move and score of each option set against the unpruned capture search."""
    out = {}
    for config in configs[1:]:
        out[config] = {}
        for depth, base_rows in nodes["raw_move_score"][configs[0]].items():
            rows = nodes["raw_move_score"][config][depth]
            differing = [(a, b) for a, b in zip(base_rows, rows) if a != b]
            score_diff = [abs(a[1] - b[1]) for a, b in zip(base_rows, rows) if a[1] != b[1]]
            out[config][depth] = {
                "positions": len(rows),
                "identical_move_and_score": len(rows) - len(differing),
                "best_move_differs": sum(a[0] != b[0] for a, b in zip(base_rows, rows)),
                "score_differs": len(score_diff),
                "median_abs_score_difference": _median(score_diff) if score_diff else 0,
                "max_abs_score_difference": max(score_diff) if score_diff else 0,
                "mate_score_involved": sum(abs(a[1]) > MATE_BOUND or abs(b[1]) > MATE_BOUND
                                           for a, b in differing),
            }
            deepest = str(max(int(d) for d in nodes["raw_move_score"][configs[0]]))
            if depth != deepest:
                # Of the positions whose score differs, which score is nearer the unpruned
                # search at the deepest depth measured?
                ref = nodes["raw_move_score"][configs[0]][deepest]
                pairs = [(abs(b[1] - r[1]), abs(a[1] - r[1]))
                         for a, b, r in zip(base_rows, rows, ref) if a[1] != b[1]]
                out[config][depth]["nearer_the_depth_" + deepest + "_unpruned_score"] = {
                    "option_set": sum(x < y for x, y in pairs),
                    "unpruned": sum(x > y for x, y in pairs),
                    "equal": sum(x == y for x, y in pairs)}
    return out


# -------------------------------------------------------------------------- speed
def speed_report(tool: Path, fens: list[str], sets: list[str], nodes: int = 20_000,
                 rounds: int = 12) -> dict:
    """Throughput (nodes per second) of each option set, interleaved: each round searches
    every position to ``nodes`` with every set, the order rotating from round to round.
    The ratio of a set to the first one is taken within the round, so slow drift of the
    machine's load cancels; the median of those ratios, their range and the load average
    are reported."""
    per_round = []
    for r in range(rounds):
        order = sets[r % len(sets):] + sets[:r % len(sets)]
        load_before = os.getloadavg()[0]
        lines = run_tool(tool, ["--speed", "--nodes", str(nodes), "--rounds", "1", "--options", ";".join(order)], fens)
        load_after = os.getloadavg()[0]
        row = {}
        for line in lines:
            _, name, total, seconds = line.split()
            row[name] = int(total) / float(seconds)
        per_round.append({"nps": row, "load_before": load_before, "load_after": load_after,
                          "order": order})
    first = sets[0]
    summary = {}
    for name in sets:
        ratios = [p["nps"][name] / p["nps"][first] for p in per_round]
        summary[name] = {
            "median_nodes_per_second": _median([p["nps"][name] for p in per_round]),
            "median_ratio_to_" + first: _median(ratios),
            "min_ratio": min(ratios), "max_ratio": max(ratios),
        }
    loads = [x for p in per_round for x in (p["load_before"], p["load_after"])]
    return {"nodes": nodes, "rounds": rounds, "positions": len(fens), "summary": summary,
            "load_average_1min_range": [min(loads), max(loads)], "per_round": per_round}


# ----------------------------------------------------------------- UCI identity
def uci_script(cases: list[dict]) -> str:
    lines = []
    for c in cases:
        lines.append(f"setoption name Selective value {'true' if c['selective'] else 'false'}")
        moves = f" moves {' '.join(c['moves'])}" if c["moves"] else ""
        lines.append(f"position fen {c['fen']}{moves}")
        limit = []
        if c["depth"]:
            limit.append(f"depth {c['depth']}")
        if c["nodes"]:
            limit.append(f"nodes {c['nodes']}")
        lines.append("go " + " ".join(limit))
    lines.append("quit")
    return "\n".join(lines) + "\n"


def uci_identity_report(main_binary: Path, branch_binary: Path) -> dict:
    """The UCI binary built from ``main`` and the one from this branch, options off, fed
    the same 3,500 classic-evaluation searches of identity_cases(): the full output
    (every info line and bestmove) must be byte-equal; ``uci`` differs only by two lines."""
    cases = [c for c in identity_cases() if c.get("evaluator", "classic") == "classic"]
    script = uci_script(cases)

    def talk(binary: Path, text: str) -> list[str]:
        run = subprocess.run([str(binary)], input=text, capture_output=True, text=True, timeout=7200)
        if run.returncode != 0:
            raise RuntimeError(run.stderr)
        return run.stdout.splitlines()

    old, new = talk(main_binary, script), talk(branch_binary, script)
    old_uci, new_uci = talk(main_binary, "uci\nquit\n"), talk(branch_binary, "uci\nquit\n")
    added = [x for x in new_uci if x not in old_uci]
    removed = [x for x in old_uci if x not in new_uci]
    return {
        "searches": len(cases), "bestmove_lines": sum(x.startswith("bestmove") for x in old),
        "output_lines": len(old), "identical_output": old == new,
        "differing_lines": sum(a != b for a, b in zip(old, new)) + abs(len(old) - len(new)),
        "uci_lines_added": added, "uci_lines_removed": removed,
    }


def uci_speed_report(binary: Path, fens: list[str], sets: dict[str, str], nodes: int = 100_000,
                     rounds: int = 12) -> dict:
    """Throughput of the UCI binary with each option set, interleaved (the order rotates
    each round); one process per set per round runs every position to ``nodes`` nodes."""
    import time

    def once(options: str) -> tuple[int, float]:
        lines = ["setoption name Selective value true"]
        lines += [f"setoption name {name} value true" for name in options.split(",") if name]
        for fen in fens:
            lines += [f"position fen {fen}", f"go nodes {nodes}"]
        lines.append("quit")
        begin = time.perf_counter()
        run = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True,
                             text=True, timeout=3600)
        seconds = time.perf_counter() - begin
        total, last = 0, 0
        for line in run.stdout.splitlines():
            if line.startswith("info") and " nodes " in line:
                last = int(line.split(" nodes ")[1].split()[0])
            elif line.startswith("bestmove"):
                total += last
        return total, seconds

    names = list(sets)
    per_round = []
    for r in range(rounds):
        order = names[r % len(names):] + names[:r % len(names)]
        before = os.getloadavg()[0]
        row = {}
        for name in order:
            total, seconds = once(sets[name])
            row[name] = total / seconds
        per_round.append({"nps": row, "order": order, "load_before": before,
                          "load_after": os.getloadavg()[0]})
    first = names[0]
    summary = {}
    for name in names:
        ratios = [p["nps"][name] / p["nps"][first] for p in per_round]
        summary[name] = {"median_nodes_per_second": _median([p["nps"][name] for p in per_round]),
                         "median_ratio_to_" + first: _median(ratios),
                         "min_ratio": min(ratios), "max_ratio": max(ratios)}
    loads = [x for p in per_round for x in (p["load_before"], p["load_after"])]
    return {"binary": "UCI build of this branch", "nodes": nodes, "rounds": rounds, "positions": len(fens),
            "summary": summary, "load_average_1min_range": [min(loads), max(loads)],
            "per_round": per_round}


def t_quantile_975(degrees: int) -> float:
    """The 97.5% quantile of Student's t for any ``degrees`` >= 3 (Cornish-Fisher expansion in the
    normal quantile; agrees with the tables to four digits from 30 degrees up)."""
    if degrees < 3:
        raise ValueError("need at least 4 pairs")
    z = statistics.NormalDist().inv_cdf(0.975)
    n = degrees
    return (z + (z**3 + z) / (4 * n) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * n**2)
            + (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / (384 * n**3))


def time_adjusted_match(binary: Path, options: str, ratio: float, seed: int, excluded: list[tuple[int, int]],
                        pairs: int = 200, nodes: int = 20_000, workers: int = 2,
                        raw_out: Path | None = None) -> dict:
    """A fixed-sample paired match at equal time: the reference (``Selective=true`` alone)
    gets ``nodes``, the candidate (``options`` added) gets ``nodes * ratio`` where ``ratio``
    is its measured throughput relative to the reference. ``scripts/run_test.py`` cannot give
    the two sides different budgets (issue #100), so the arena runs the games directly.
    ``excluded`` lists (seed, pairs played) of the screens: those openings are not reused.
    The interval is the paired t interval over the pair scores (colour-reversed)."""
    import math

    from chessbot.arena.match import _pair_tasks, run_games, tally
    from chessbot.arena.openings_large import get_openings, select_openings
    from chessbot.arena.spec import build_player

    used = set()
    for screen_seed, played in excluded:
        used.update(select_openings(len(get_openings()), screen_seed)[:played])
    order = [o for o in select_openings(len(get_openings()), seed) if o not in used][:pairs]
    candidate_nodes = round(nodes * ratio)
    a = f"uci:{binary}@Selective=true" + "".join(f"@{o}=true" for o in options.split(",")) + f"@nodes={candidate_nodes}"
    b = f"uci:{binary}@Selective=true@nodes={nodes}"
    name = build_player(a).name
    games = run_games(_pair_tasks(a, b, order, 300), workers=workers)
    assert len(games) == 2 * pairs
    scores = [(x.score_for(name) + y.score_for(name)) / 2 for x, y in zip(games[::2], games[1::2], strict=True)]
    if raw_out is not None:  # the games are expensive: keep the raw result before any statistics
        raw_out.write_text(json.dumps({"seed": seed, "pairs": pairs, "pair_scores": scores,
                                       "offenders": [g.offender for g in games]}) + "\n")
    assert all(g.offender is None for g in games)
    mean = statistics.mean(scores)
    t_value = t_quantile_975(pairs - 1)  # two-sided 95%, pairs - 1 degrees of freedom

    def elo(p: float) -> float:
        return 400 * math.log10(p / (1 - p))

    margin = t_value * statistics.stdev(scores) / math.sqrt(pairs)
    wins, draws, losses = tally(games, name)
    return {"seed": seed, "pairs": pairs, "reference_nodes": nodes, "candidate_nodes": candidate_nodes,
            "throughput_ratio": ratio, "candidate": options, "wins": wins, "draws": draws, "losses": losses,
            "score": mean, "score_interval_95": [mean - margin, mean + margin],
            "relative_elo": elo(mean), "elo_interval_95": [elo(mean - margin), elo(mean + margin)],
            "forfeits": sum(g.offender is not None for g in games),
            "excluded_openings": len(used)}


# ===================================================================== stage 2 (issue #109)
# Baseline of every stage 2 measurement: classic evaluation, Selective and QsSee on.
STAGE2_BASE = "selective,see"
# Seeds of the stage 2 position sets (not match seeds): proved mates in two and in three,
# the extra identity cases, the throughput positions (a prefix of the stage 1 set).
MATE2_SEED = 1090208
MATE3_SEED = 1090209
IDENTITY2_SEED = 1090210
STAGE1_POSITIONS = REPO_ROOT / "results" / "core-search" / "stage-1" / "positions.json"
# qs_check option word -> UCI option name. A baseline is a comma separated list of the words.
UCI_OPTION = {"selective": "Selective", "see": "QsSee", "delta": "QsDelta", "deltachecks": "QsDeltaChecks",
              "rfp": "Rfp", "futility": "Futility", "lmp": "Lmp", "checkext": "CheckExt",
              "malus": "HistoryMalus", "counter": "CounterMove", "conthist": "ContHistory",
              "seeorder": "SeeOrder", "threat": "ThreatOrder", "pvs": "Pvs",
              "lmrtable": "LmrTable", "iir": "Iir", "aspiration": "Aspiration", "keephash": "KeepHashMove"}
# Every option added since the engine's first search, switched off explicitly by the identity check.
OFF_OPTIONS = ["Rfp", "Futility", "Lmp", "CheckExt", "QsDeltaChecks", "HistoryMalus", "CounterMove",
               "ContHistory", "SeeOrder", "ThreatOrder", "Pvs", "LmrTable", "Iir", "Aspiration", "KeepHashMove"]
# Baseline of the stage 3 measurements (the product decision after stage 2b).
STAGE3_BASE = "selective,see,rfp,futility,checkext"


def uci_base(words: str) -> dict[str, str]:
    """The UCI setoption values (name -> "true") that a comma separated baseline of qs_check words means."""
    return {UCI_OPTION[w]: "true" for w in words.split(",") if w and w != "-"}


def mate_within(board: chess.Board, n: int) -> bool:
    """The side to move can force checkmate within ``n`` of its own moves: exhaustive, by
    python-chess, independent of the engine. Only a checking move can mate, so the last
    move is tried among checks alone."""
    moves = list(board.legal_moves)
    checks = [m for m in moves if board.gives_check(m)]
    for move in checks + ([m for m in moves if m not in checks] if n > 1 else []):
        board.push(move)
        try:
            if board.is_checkmate():
                return True
            if n > 1:
                replies = list(board.legal_moves)
                if replies and all(_after_reply_mates(board, reply, n - 1) for reply in replies):
                    return True
        finally:
            board.pop()
    return False


def _after_reply_mates(board: chess.Board, reply: chess.Move, n: int) -> bool:
    board.push(reply)
    try:
        return mate_within(board, n)
    finally:
        board.pop()


def move_forces_mate(fen: str, uci: str, n: int) -> bool:
    """Does ``uci`` (a legal move) force checkmate within ``n`` of our own moves, counting it?"""
    board = chess.Board(fen)
    move = chess.Move.from_uci(uci)
    if move not in board.legal_moves:
        return False
    board.push(move)
    if board.is_checkmate():
        return True
    if n < 2:
        return False
    replies = list(board.legal_moves)
    return bool(replies) and all(_after_reply_mates(board, reply, n - 1) for reply in replies)


def _prove_three(job: tuple[str, str]) -> bool:
    fen, uci = job
    return move_forces_mate(fen, uci, 3)


def _two_job(fen: str) -> list[str]:
    return sorted(mating_first_moves(chess.Board(fen), 2))


def build_mate_sets(tool: Path, candidates: int = 14_000, want: int = 200, workers: int = 2) -> dict:
    """Mates in two (seed MATE2_SEED) and in three (seed MATE3_SEED), each proved by exhaustive
    search with python-chess. The engine (every option off, selective off) only proposes
    positions: depth 4 finding a mate in two, depth 6 finding a mate in three on positions it
    scores at least +400 at depth 4. Every claim is then proved: for a mate in two, the full set
    of first moves that force mate within two; for a mate in three, that no mate within two
    exists and that the engine's first move forces mate within three. A position the proof does
    not confirm is dropped and counted."""
    two_fens = _mate_candidates(random.Random(MATE2_SEED), candidates)
    shallow = _batch(tool, "-", 4, 0, two_fens)
    two_claims = [f for f, r in zip(two_fens, shallow) if r[1] == MATE - 3]
    with ProcessPoolExecutor(workers) as pool:
        firsts = list(pool.map(_two_job, two_claims, chunksize=4))
    two = [{"fen": f, "mating_first_moves": m} for f, m in zip(two_claims, firsts) if m]
    refuted_two = len(two_claims) - len(two)

    three_fens = _mate_candidates(random.Random(MATE3_SEED), candidates)
    shallow = _batch(tool, "-", 4, 0, three_fens)
    rest = [f for f, r in zip(three_fens, shallow) if -MATE_BOUND < r[1] and r[1] >= 400]
    deep = _batch(tool, "-", 6, 0, rest)
    claims = [(f, r[0]) for f, r in zip(rest, deep) if r[1] == MATE - 5]
    with ProcessPoolExecutor(workers) as pool:
        in_two = list(pool.map(_two_job, [f for f, _ in claims], chunksize=4))
        proved = list(pool.map(_prove_three, [c for c, m in zip(claims, in_two) if not m], chunksize=2))
    survivors = [c for c, m in zip(claims, in_two) if not m]
    three = [{"fen": f, "engine_first_move": mv} for (f, mv), ok in zip(survivors, proved) if ok]
    return {
        "mate_in_two_seed": MATE2_SEED, "mate_in_three_seed": MATE3_SEED, "candidates_each": candidates,
        "how": "seeded random playouts of 20 to 110 plies; the engine with every option off and selective "
               "off proposed forced mates (depth 4 for mate in two; depth 6 for mate in three on positions "
               "it scored at least +400 at depth 4); every proposal was then proved with python-chess by "
               "exhaustive search. Test material only: the engine never reads these files.",
        "mate_in_two_claims": len(two_claims), "mate_in_two_refuted": refuted_two,
        "mate_in_two_available": len(two),
        "mate_in_three_claims": len(claims), "mate_in_three_had_a_mate_in_two_or_less": sum(bool(m) for m in in_two),
        "mate_in_three_unproved": len(survivors) - len(three), "mate_in_three_available": len(three),
        "mate_in_two": two[:want], "mate_in_three": three[:want],
    }


def tactics_report(tool: Path, mates: dict, sets: dict[str, str], budgets=(5_000, 20_000),
                   workers: int = 2, batch=None) -> dict:
    """Which proved mates each option set finds at each node budget, position by position, and
    the positions lost and gained against the first set. A mate in two is found when the move
    is one of the proved mating first moves; a mate in three when the move forces mate within
    three (proved exhaustively on the move returned). ``batch(options, depth, nodes, fens)`` runs the
    searches (default: the qs_check tool, classic evaluation; see uci_batch for the network)."""
    if batch is None:
        def batch(options, depth, nodes, fens):
            return _batch(tool, options, depth, nodes, fens)
    two = mates["mate_in_two"]
    three = mates["mate_in_three"]
    raw: dict[str, dict[int, dict]] = {}
    for name, options in sets.items():
        raw[name] = {}
        for budget in budgets:
            r2 = batch(options, 0, budget, [m["fen"] for m in two])
            r3 = batch(options, 0, budget, [m["fen"] for m in three])
            raw[name][budget] = {"two": [r[0] for r in r2], "three": [r[0] for r in r3],
                                 "two_scores": [r[1] for r in r2], "three_scores": [r[1] for r in r3]}
    jobs = sorted({(m["fen"], mv) for name in raw for budget in raw[name]
                   for m, mv in zip(three, raw[name][budget]["three"])})
    with ProcessPoolExecutor(workers) as pool:
        verdicts = dict(zip(jobs, pool.map(_prove_three, jobs, chunksize=2)))
    found: dict[str, dict[int, dict]] = {}
    for name in raw:
        found[name] = {}
        for budget in budgets:
            f2 = [int(mv in set(m["mating_first_moves"])) for m, mv in zip(two, raw[name][budget]["two"])]
            f3 = [int(verdicts[(m["fen"], mv)]) for m, mv in zip(three, raw[name][budget]["three"])]
            found[name][budget] = {"two": f2, "three": f3}
    first = next(iter(sets))
    report: dict = {"baseline": first, "options": sets, "budgets": list(budgets),
                    "mate_in_two_total": len(two), "mate_in_three_total": len(three), "sets": {}}
    for name in sets:
        report["sets"][name] = {}
        for budget in budgets:
            entry = {}
            for kind in ("two", "three"):
                mine, base = found[name][budget][kind], found[first][budget][kind]
                entry[kind] = {
                    "found": sum(mine),
                    "lost_positions": [i for i, (a, b) in enumerate(zip(mine, base)) if b and not a],
                    "gained_positions": [i for i, (a, b) in enumerate(zip(mine, base)) if a and not b],
                }
            report["sets"][name][str(budget)] = entry
    report["found_flags"] = {n: {str(b): found[n][b] for b in budgets} for n in found}
    return report


def uci_session(binary: Path, config: list[str], searches: list[dict], timeout: int = 7200) -> list[str]:
    """One UCI process: ``config`` setoption lines, then the searches in order. Returns the
    whole output (every line)."""
    lines = list(config)
    for c in searches:
        moves = f" moves {' '.join(c['moves'])}" if c["moves"] else ""
        lines.append(f"position fen {c['fen']}{moves}")
        limit = []
        if c["depth"]:
            limit.append(f"depth {c['depth']}")
        if c["nodes"]:
            limit.append(f"nodes {c['nodes']}")
        lines.append("go " + " ".join(limit))
    lines.append("quit")
    run = subprocess.run([str(binary)], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=timeout)
    if run.returncode != 0:
        raise RuntimeError(run.stderr)
    return run.stdout.splitlines()


def uci_identity2_report(main_binary: Path, branch_binary: Path, nets: dict[str, str]) -> dict:
    """The UCI binary built from ``main`` against this branch's with every new option at its
    default (and, for the branch, set explicitly to false): the whole output, every ``info`` line
    and ``bestmove``, must be byte-equal. Configurations: classic evaluation, QsSee off and on,
    over the 3,500 classic cases of identity_cases() (selective as the case says); and each
    network file (float and integer format) over a seeded subset with QsSee alternating.
    ``nets`` maps a label to an EvalFile path."""
    cases = [c for c in identity_cases() if c.get("evaluator", "classic") == "classic"]
    off_flags = [f"setoption name {n} value false" for n in OFF_OPTIONS]
    rng = random.Random(IDENTITY2_SEED)
    runs = []
    plan = [("classic", None, True, cases), ("classic", None, False, cases)]
    for label, path in nets.items():
        subset = rng.sample(cases, 700)
        plan.append((label, path, True, subset))
        plan.append((label, path, False, subset))
    total = mismatching = in_check = mates = 0
    for label, path, see_on, subset in plan:
        # Group by the Selective setting so a configuration is set once, not per search.
        for selective in (True, False):
            group = [c for c in subset if bool(c["selective"]) == selective]
            config = [f"setoption name Selective value {'true' if selective else 'false'}",
                      f"setoption name QsSee value {'true' if see_on else 'false'}"]
            if path:
                config.append(f"setoption name EvalFile value {path}")
            old = uci_session(main_binary, config, group)
            new = uci_session(branch_binary, config, group)
            explicit = uci_session(branch_binary, config + off_flags, group)
            differing = sum(a != b for a, b in zip(old, new)) + abs(len(old) - len(new))
            differing += sum(a != b for a, b in zip(old, explicit)) + abs(len(old) - len(explicit))
            total += len(group)
            mismatching += differing
            boards = []
            for c in group:
                board = chess.Board(c["fen"])
                for uci in c["moves"]:
                    board.push_uci(uci)
                boards.append(board)
            in_check += sum(b.is_check() for b in boards)
            mates += sum(1 for line in old if " score mate " in line)
            runs.append({"evaluation": label, "qs_see": see_on, "selective": selective, "searches": len(group),
                         "output_lines": len(old), "differing_lines": differing})
    def listing(binary: Path) -> list[str]:
        run = subprocess.run([str(binary)], input="uci\nquit\n", capture_output=True, text=True, timeout=60)
        return run.stdout.splitlines()
    before, after = listing(main_binary), listing(branch_binary)
    return {
        "searches": total, "configurations": runs, "differing_output_lines": mismatching,
        "searches_starting_in_check": in_check, "searches_ending_in_a_mate_score": mates,
        "uci_lines_added": [x for x in after if x not in before],
        "uci_lines_removed": [x for x in before if x not in after],
        "compared": "every output line; branch run with the options at default and set to false",
    }


def uci_identity_on_report(old_binary: Path, new_binary: Path, option_sets: dict[str, str],
                           nets: dict[str, str], subset: int = 700) -> dict:
    """Two UCI binaries with options ON: for every option set (comma separated option names, on top
    of Selective as each case says and QsSee on) over the 3,500 classic cases of identity_cases(),
    and over ``subset`` of them with each network file, every output line (info and bestmove: move,
    score, depth, nodes) must be equal. Used to prove that a change which must not change what is
    searched (stage 2 follow-up, part 2) did not."""
    cases = [c for c in identity_cases() if c.get("evaluator", "classic") == "classic"]
    rng = random.Random(IDENTITY2_SEED)
    plan = [("classic", None, cases)] + [(label, path, rng.sample(cases, subset)) for label, path in nets.items()]
    runs, total, differing, in_check = [], 0, 0, 0
    for label, path, chosen in plan:
        for set_name, options in option_sets.items():
            for selective in (True, False):
                group = [c for c in chosen if bool(c["selective"]) == selective]
                config = [f"setoption name Selective value {'true' if selective else 'false'}",
                          "setoption name QsSee value true"]
                config += [f"setoption name {name} value true" for name in options.split(",") if name]
                if path:
                    config.append(f"setoption name EvalFile value {path}")
                old = uci_session(old_binary, config, group)
                new = uci_session(new_binary, config, group)
                diff = sum(a != b for a, b in zip(old, new)) + abs(len(old) - len(new))
                total += len(group)
                differing += diff
                boards = []
                for c in group:
                    board = chess.Board(c["fen"])
                    for uci in c["moves"]:
                        board.push_uci(uci)
                    boards.append(board)
                in_check += sum(b.is_check() for b in boards)
                runs.append({"evaluation": label, "options": set_name, "selective": selective,
                             "searches": len(group), "differing_lines": diff})
    return {"searches": total, "differing_output_lines": differing, "searches_starting_in_check": in_check,
            "configurations": runs}


def uci_speed2_report(binary: Path, fens: list[str], sets: dict[str, str], nodes: int = 300_000,
                      rounds: int = 12, eval_file: str | None = None, baseline: str = STAGE2_BASE) -> dict:
    """Throughput of the UCI binary with each option set (comma separated UCI option names on top of
    the baseline, a comma separated list of qs_check words), interleaved, as uci_speed_report."""
    base = uci_base(baseline)
    import time

    def once(spec: str) -> tuple[int, float]:
        options, _, other = spec.partition("@")  # "Opt1,Opt2@path": another binary for this set
        exe = Path(other) if other else binary
        lines = [f"setoption name {k} value {v}" for k, v in base.items()]
        if eval_file:
            lines.append(f"setoption name EvalFile value {eval_file}")
        lines += [f"setoption name {name} value true" for name in options.split(",") if name]
        for fen in fens:
            lines += [f"position fen {fen}", f"go nodes {nodes}"]
        lines.append("quit")
        begin = time.perf_counter()
        run = subprocess.run([str(exe)], input="\n".join(lines) + "\n", capture_output=True, text=True, timeout=3600)
        seconds = time.perf_counter() - begin
        total, last = 0, 0
        for line in run.stdout.splitlines():
            if line.startswith("info") and " nodes " in line:
                last = int(line.split(" nodes ")[1].split()[0])
            elif line.startswith("bestmove"):
                total += last
        return total, seconds

    names = list(sets)
    per_round = []
    for r in range(rounds):
        order = names[r % len(names):] + names[:r % len(names)]
        before = os.getloadavg()[0]
        row = {}
        for name in order:
            total, seconds = once(sets[name])
            row[name] = total / seconds
        per_round.append({"nps": row, "order": order, "load_before": before, "load_after": os.getloadavg()[0]})
    first = names[0]
    summary = {}
    for name in names:
        ratios = [p["nps"][name] / p["nps"][first] for p in per_round]
        summary[name] = {"median_nodes_per_second": _median([p["nps"][name] for p in per_round]),
                         "median_ratio_to_" + first: _median(ratios), "min_ratio": min(ratios),
                         "max_ratio": max(ratios)}
    loads = [x for p in per_round for x in (p["load_before"], p["load_after"])]
    return {"nodes_per_search": nodes, "rounds": rounds, "positions": len(fens), "baseline": baseline,
            "sets": sets, "summary": summary,
            "load_average_1min_range": [min(loads), max(loads)], "per_round": per_round}


def uci_batch(binary: Path, eval_file: str | None, options: str, depth: int, nodes: int,
              fens: list[str]) -> list[list]:
    """One UCI session: ``options`` are qs_check words (the set to switch on), ``eval_file`` the
    network or None for the classic evaluation. One search per position; rows are
    [move, score, depth, nodes] as _batch gives (a mate score is 30,000 minus its plies)."""
    config = [f"setoption name {name} value true" for name in uci_base(options)]
    if eval_file:
        config.append(f"setoption name EvalFile value {eval_file}")
    searches = [{"fen": fen, "moves": [], "depth": depth, "nodes": nodes} for fen in fens]
    rows, last = [], None
    for line in uci_session(binary, config, searches):
        if line.startswith("info") and " score " in line:
            fields = line.split()
            kind, value = fields[fields.index("score") + 1], int(fields[fields.index("score") + 2])
            score = value if kind == "cp" else (MATE - (2 * value - 1) if value > 0 else -MATE - 2 * value)
            last = [score, int(fields[fields.index("depth") + 1]), int(fields[fields.index("nodes") + 1])]
        elif line.startswith("bestmove"):
            move = line.split()[1]
            rows.append([move, *last] if last else [move, 0, 0, 0])
            last = None
    assert len(rows) == len(fens)
    return rows


def _order_job(job: tuple) -> dict:
    tool, options, depth, fens = job
    totals = [0, 0, 0, 0]
    for row in run_tool(Path(tool), ["--order"], [f"{options}\t{depth}\t0\t{fen}\t" for fen in fens]):
        _, _, _, nodes, cutoffs, first, index_sum = row.split()
        for k, value in enumerate((nodes, cutoffs, first, index_sum)):
            totals[k] += int(value)
    nodes, cutoffs, first, index_sum = totals
    return {"nodes": nodes, "cutoff_nodes": cutoffs, "first_move_cut_share": first / cutoffs,
            "mean_cut_index": index_sum / cutoffs}


def order_report(tool: Path, fens: list[str], named: dict[str, str], base: str, depth: int = 8,
                 workers: int = 2) -> dict:
    """Ordering quality with no games: summed over ``fens``, searched to ``depth`` (iterative, so the
    figures include the shallower iterations), the share of cut-off nodes of the main search at which
    the first move in the order caused the cut-off, and the mean index (0 = first) of the cutting
    move. ``tool`` must be built with -DCORE_ORDER_STATS. ``named`` maps a label to extra qs_check words."""
    jobs = [(str(tool), ",".join(x for x in (base, words) if x and x != "-") or "-", depth, fens)
            for words in named.values()]
    with ProcessPoolExecutor(workers) as pool:
        results = list(pool.map(_order_job, jobs))
    return {"depth": depth, "positions": len(fens), "baseline": base,
            "sets": {label: {"options": job[1], **result} for (label, _), job, result in zip(named.items(), jobs, results)}}


def _uci_nodes_job(job: tuple) -> dict:
    binary, eval_file, options, fens, depths, budgets = job
    nodes, reached = {}, {}
    for depth in depths:
        nodes[depth] = [r[3] for r in uci_batch(Path(binary), eval_file, options, depth, 0, fens)]
    for budget in budgets:
        reached[budget] = [r[2] for r in uci_batch(Path(binary), eval_file, options, 0, budget, fens)]
    return {"nodes": nodes, "reached": reached}


def uci_nodes_report(binary: Path, eval_file: str | None, fens: list[str], named: dict[str, str], base: str,
                     depths=(8, 10), budgets=(20_000, 200_000), workers: int = 2) -> dict:
    """Nodes to finish each depth (median over positions) and the depth finished within each node
    budget, through the UCI binary (so with a network). ``named`` maps a label to extra qs_check words."""
    jobs = [(str(binary), eval_file, ",".join(x for x in (base, words) if x and x != "-"), fens, list(depths),
             list(budgets)) for words in named.values()]
    with ProcessPoolExecutor(workers) as pool:
        runs = list(pool.map(_uci_nodes_job, jobs))
    report = {"positions": len(fens), "baseline": base, "network": bool(eval_file), "sets": {}}
    for label, job, run in zip(named, jobs, runs):
        report["sets"][label] = {
            "options": job[2],
            "median_nodes_to_depth": {str(d): _median(run["nodes"][d]) for d in depths},
            "mean_depth_within_budget": {str(b): statistics.mean(run["reached"][b]) for b in budgets},
            "raw_nodes": {str(d): run["nodes"][d] for d in depths},
            "raw_reached": {str(b): run["reached"][b] for b in budgets},
        }
    return report


def _pvs_rate_job(job: tuple) -> dict:
    tool, options, depth, fens = job
    scouts = researches = aborted = nodes = 0
    for row in run_tool(Path(tool), ["--pvsstats"], [f"{options}\t{depth}\t0\t{fen}\t" for fen in fens]):
        _, _, _, spent, found, again, cut = row.split()
        nodes += int(spent)
        scouts += int(found)
        researches += int(again)
        aborted += int(cut)
    return {"depth": depth, "nodes": nodes, "scouts": scouts, "researches": researches,
            "rate": researches / scouts if scouts else 0.0}


def pvs_rate_report(tool: Path, fens: list[str], options: str, depths=range(2, 9), workers: int = 2) -> dict:
    """The re-search rate of ``Pvs`` without games: over ``fens`` searched to each depth (iterative, so the
    figures include the shallower iterations), the null-window searches Pvs made at full depth ("scouts"),
    how many scored inside (alpha, beta) and were searched again with the full window, and the ratio.
    ``tool`` must be built with -DCORE_ORDER_STATS (classic evaluation: the tool has no network)."""
    jobs = [(str(tool), options, d, fens) for d in depths]
    with ProcessPoolExecutor(workers) as pool:
        rows = list(pool.map(_pvs_rate_job, jobs))
    scouts = sum(r["scouts"] for r in rows)
    researches = sum(r["researches"] for r in rows)
    return {"options": options, "positions": len(fens), "evaluation": "classic", "by_depth": rows,
            "scouts": scouts, "researches": researches, "rate": researches / scouts if scouts else 0.0}


# ---------------------------------------------------------------------------- main
def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["see", "identity", "nodes", "mates", "tactics", "speed", "uci-identity", "uci-speed", "time-adjusted",
                                                  "nodes2", "mates2", "tactics2", "uci-identity2", "uci-speed2", "uci-identity-on",
                                                  "order", "uci-nodes", "pvs-rate"])
    parser.add_argument("--base", type=Path, help="search_check built from origin/main (identity)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--tool", type=Path, help="a built qs_check (default: build one in $TMPDIR)")
    parser.add_argument("--main-uci", type=Path, help="UCI binary built from origin/main (uci-identity)")
    parser.add_argument("--branch-uci", type=Path, help="UCI binary built from this branch (uci-identity)")
    parser.add_argument("--options", default="QsSee,QsDelta", help="candidate options (time-adjusted)")
    parser.add_argument("--ratio", type=float, help="candidate throughput relative to the reference")
    parser.add_argument("--seed", type=int, help="opening-order seed (time-adjusted)")
    parser.add_argument("--excluded", nargs="*", default=[], help="SEED:PAIRS of screens whose openings are not reused")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--positions", type=int, default=20_000)
    parser.add_argument("--sets", nargs="*", default=[], help="LABEL=OPTIONS option sets (tactics2, nodes2, uci-speed2)")
    parser.add_argument("--nets", nargs="*", default=[], help="LABEL=PATH EvalFile networks (uci-identity2)")
    parser.add_argument("--speed-nodes", type=int, default=300_000)
    parser.add_argument("--speed-positions", type=int, default=60)
    parser.add_argument("--rounds", type=int, default=12)
    parser.add_argument("--eval-file", default=None, help="EvalFile network for uci-speed2")
    parser.add_argument("--pairs", type=int, default=200, help="opening pairs (time-adjusted)")
    parser.add_argument("--tag", default="", help="prefix of the output file name (tactics2, uci-speed2)")
    parser.add_argument("--depths", type=int, nargs="*", default=[8, 10], help="depths to finish (uci-nodes, pvs-rate)")
    parser.add_argument("--budgets", type=int, nargs="*", default=[5_000, 20_000], help="node budgets (tactics2)")
    parser.add_argument("--baseline", default=STAGE2_BASE,
                        help="comma separated qs_check words every set is added to (nodes2, tactics2, order, "
                             "uci-nodes, uci-speed2); default the stage 2 baseline")
    args = parser.parse_args()
    tool = args.tool or build_tool(Path(os.environ.get("TMPDIR", "/tmp")) / "chessbot-qs-check")
    args.out.mkdir(parents=True, exist_ok=True)
    if args.command == "identity":
        if not args.base:
            raise SystemExit("identity needs --base: a search_check built from origin/main")
        from scripts import run_core_selective as sel

        current = sel.build_check(Path(os.environ.get("TMPDIR", "/tmp")) / "chessbot-search-check-branch")
        report = identity_report(args.base, current, tool)
        (args.out / "identity.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps({k: v for k, v in report.items() if not k.startswith("first_")}, indent=2))
    if args.command == "nodes":
        fens = middlegame_positions(tool)
        (args.out / "positions.json").write_text(json.dumps({"seed": NODES_SEED, "fens": fens}, indent=1) + "\n")
        configs = ["-", "see", "delta", "see,delta"]
        report = {"seed": NODES_SEED}
        for selective, depths in ((True, range(2, 9)), (False, range(2, 7))):
            key = "selective_on" if selective else "selective_off"
            report[key] = nodes_report(tool, fens, configs, selective, depths, (20_000, 200_000), args.workers)
            print(key, "done", flush=True)
        (args.out / (args.tag + "nodes-raw.json")).write_text(json.dumps(report) + "\n")
        compact = {k: {kk: vv for kk, vv in v.items() if not kk.startswith("raw_")}
                   for k, v in report.items() if isinstance(v, dict)}
        (args.out / (args.tag + "nodes.json")).write_text(json.dumps(compact, indent=1) + "\n")
        print(json.dumps(compact["selective_on"]["nodes_to_depth"], indent=1))
    if args.command == "mates":
        mates = build_mate_set(tool)
        (args.out / "mate-positions.json").write_text(json.dumps(mates, indent=1) + "\n")
        print({k: v for k, v in mates.items() if not isinstance(v, list)})
    if args.command == "tactics":
        mates = json.loads((args.out / "mate-positions.json").read_text())
        report = {"mates": mate_report(tool, mates)}
        raw = args.out / "nodes-raw.json"
        if raw.exists():
            nodes = json.loads(raw.read_text())
            report["fixed_depth_score_comparison"] = {
                key: score_comparison(nodes[key], ["-", "see", "delta", "see,delta"])
                for key in ("selective_on", "selective_off")}
        (args.out / "tactics.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report["mates"], indent=1))
    if args.command == "uci-identity":
        report = uci_identity_report(args.main_uci, args.branch_uci)
        (args.out / "uci-identity.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report, indent=1))
    if args.command == "uci-speed":
        fens = json.loads((args.out / "positions.json").read_text())["fens"][:100]
        sets = {"off": "", "QsSee": "QsSee", "QsDelta": "QsDelta", "both": "QsSee,QsDelta"}
        report = uci_speed_report(args.branch_uci, fens, sets)
        (args.out / "uci-speed.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps({k: v for k, v in report.items() if k != "per_round"}, indent=1))
    if args.command == "time-adjusted":
        report = time_adjusted_match(args.branch_uci, args.options, args.ratio, args.seed,
                                     [tuple(map(int, x.split(":"))) for x in args.excluded], pairs=args.pairs,
                                     raw_out=args.out / "time-adjusted-raw.json")
        (args.out / "time-adjusted.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report, indent=1))
    if args.command == "mates2":
        mates = build_mate_sets(tool, workers=args.workers)
        (args.out / "mate-positions.json").write_text(json.dumps(mates, indent=1) + "\n")
        print({k: v for k, v in mates.items() if not isinstance(v, list)})
    if args.command in ("nodes2", "tactics2", "uci-speed2", "uci-identity-on", "order", "uci-nodes"):
        named = dict(x.split("=", 1) for x in args.sets)
    if args.command == "nodes2":
        fens = json.loads(STAGE1_POSITIONS.read_text())["fens"]
        configs = list(named.values())
        report = nodes_report(tool, fens, configs, True, range(2, 11), (20_000, 200_000), args.workers, base=args.baseline)
        report["labels"] = {label: opts for label, opts in named.items()}
        (args.out / (args.tag + "nodes-raw.json")).write_text(json.dumps(report) + "\n")
        compact = {k: v for k, v in report.items() if not k.startswith("raw_")}
        (args.out / (args.tag + "nodes.json")).write_text(json.dumps(compact, indent=1) + "\n")
        print(json.dumps(compact["nodes_to_depth"], indent=1))
    if args.command == "order":
        fens = json.loads(STAGE1_POSITIONS.read_text())["fens"]
        report = order_report(tool, fens, named, args.baseline, workers=args.workers)
        (args.out / (args.tag + "order.json")).write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report, indent=1))
    if args.command == "pvs-rate":
        fens = json.loads(STAGE1_POSITIONS.read_text())["fens"]
        report = pvs_rate_report(tool, fens, args.baseline + ",pvs", depths=range(2, 9), workers=args.workers)
        (args.out / (args.tag + "pvs-rate.json")).write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report, indent=1))
    if args.command == "uci-nodes":
        fens = json.loads(STAGE1_POSITIONS.read_text())["fens"]
        report = uci_nodes_report(args.branch_uci, args.eval_file, fens, named, args.baseline, depths=tuple(args.depths),
                                  workers=args.workers)
        (args.out / (args.tag + "uci-nodes-raw.json")).write_text(json.dumps(report) + "\n")
        compact = {k: ({lab: {kk: vv for kk, vv in v.items() if not kk.startswith("raw_")} for lab, v in val.items()}
                       if k == "sets" else val) for k, val in report.items()}
        (args.out / (args.tag + "uci-nodes.json")).write_text(json.dumps(compact, indent=1) + "\n")
        print(json.dumps(compact, indent=1))
    if args.command == "tactics2":
        mates = json.loads((args.out / "mate-positions.json").read_text())
        batch = None
        if args.eval_file:
            def batch(options, depth, nodes, fens):
                return uci_batch(args.branch_uci, args.eval_file, options, depth, nodes, fens)
        report = tactics_report(tool, mates, {label: ",".join(x for x in (args.baseline, opts) if x and x != "-")
                                              for label, opts in named.items()}, workers=args.workers,
                                budgets=tuple(args.budgets), batch=batch)
        name = args.out / (args.tag + "tactics.json" if args.tag else "tactics.json")
        name.write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps({k: v for k, v in report.items() if k != "found_flags"}, indent=1))
    if args.command == "uci-identity2":
        nets = dict(x.split("=", 1) for x in args.nets)
        report = uci_identity2_report(args.main_uci, args.branch_uci, nets)
        (args.out / "uci-identity.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps(report, indent=1))
    if args.command == "uci-identity-on":
        sets_on = dict(x.split("=", 1) for x in args.sets)
        nets = dict(x.split("=", 1) for x in args.nets)
        report = uci_identity_on_report(args.main_uci, args.branch_uci, sets_on, nets)
        (args.out / (args.tag + "identity.json")).write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps({k: v for k, v in report.items() if k != "configurations"}, indent=1))
    if args.command == "uci-speed2":
        fens = json.loads(STAGE1_POSITIONS.read_text())["fens"][:args.speed_positions]
        sets = {label: opts for label, opts in named.items()}
        report = uci_speed2_report(args.branch_uci, fens, sets, args.speed_nodes, args.rounds, args.eval_file,
                                   args.baseline)
        (args.out / (args.tag + "speed.json" if args.tag else "speed.json")).write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps({k: v for k, v in report.items() if k != "per_round"}, indent=1))
    if args.command == "speed":
        fens = json.loads((args.out / "positions.json").read_text())["fens"]
        sets = ["selective", "selective,see", "selective,delta", "selective,see,delta"]
        report = speed_report(tool, fens, sets)
        (args.out / "speed.json").write_text(json.dumps(report, indent=1) + "\n")
        print(json.dumps({k: v for k, v in report.items() if k != "per_round"}, indent=1))
    if args.command == "see":
        report = see_report(tool, args.positions, workers=args.workers)
        (args.out / "see.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps({k: v for k, v in report.items() if not k.startswith("first_")}, indent=2))


if __name__ == "__main__":
    main()

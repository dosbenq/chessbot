"""Prove the compiled core's selective search is the Python one, search for search.

Every case is a root position (a FEN plus an optional move history), a depth and/or
node limit, and a switch. The Python engine (``Searcher(selective=...)``) and the
core's ``search_check`` program must agree on move, score, completed depth and node
count. One difference in any of them is a bug in the port.

    uv run python scripts/run_core_selective.py parity --workers 3
    uv run python scripts/run_core_selective.py baseline --binary PATH_TO_MAIN_BUILD
    uv run python scripts/run_core_selective.py match --games 256 --workers 3

``parity`` writes ``results/core-selective-v1/parity.json``. ``baseline`` compares
selective-off ``search_check`` with a UCI binary built from ``main`` before this change
(``git archive ec198c8 core``, then ``sh core/build.sh``) on every case. ``match`` is for
information only: the core with selective search against the core without it.
The tests (tests/test_core_selective.py) reuse ``generate`` and ``compare``.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import chess

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.engine.search import MATE, MATE_BOUND, Searcher

REPO_ROOT = Path(__file__).resolve().parents[1]
RESULTS = REPO_ROOT / "results" / "core-selective-v1"
SEED = 7401

# Cases per category at scale 1.0. The selective categories sum to 2,060.
SELECTIVE_COUNTS = {
    "zugzwang": 400,
    "in-check": 300,
    "mate": 360,
    "node-budget": 380,
    "stalemate-trap": 160,
    "fifty-move": 150,
    "repetition": 150,
    "general": 100,
    "material-evaluator": 60,
}
OFF_COUNTS = {"off-general": 300, "off-endgame": 150, "off-node-budget": 150,
              "off-material-evaluator": 40}

# The position from the review of #49: White is stalemated with an entombed bishop.
REVIEW_FEN = "8/8/8/8/8/5p1p/5P1P/5kBK w - - 0 1"
# One move earlier: Black to move, and Ke1-f1 stalemates White.
REVIEW_PARENT = "8/8/8/8/8/5p1p/5P1P/4k1BK b - - 0 1"


# ------------------------------------------------------------------- positions
def _playout(rng: random.Random, plies: int, check_bias: float = 0.0) -> chess.Board:
    board = chess.Board()
    for _ in range(plies):
        moves = list(board.legal_moves)
        if not moves:
            break
        pool = moves
        if check_bias and rng.random() < check_bias:
            checks = [m for m in moves if board.gives_check(m)]
            pool = checks or moves
        elif rng.random() < 0.3:
            pool = [m for m in moves if board.is_capture(m)] or moves
        board.push(rng.choice(pool))
    return board


def _live(board: chess.Board) -> bool:
    return board.is_valid() and any(board.legal_moves)


def _fresh(board: chess.Board) -> str:
    """The FEN of a board, to be searched with no history before it."""
    return board.fen()


def _zugzwang_position(rng: random.Random) -> str:
    """Kings and pawns, often with facing pawns, and a minor piece for one side."""
    while True:
        board = chess.Board(None)
        white_pawns, black_pawns = rng.randint(1, 3), rng.randint(1, 3)
        for _ in range(rng.randint(0, 2)):  # a blocked pair on one file
            file_ = rng.randrange(8)
            rank = rng.randint(1, 5)
            board.set_piece_at(chess.square(file_, rank), chess.Piece(chess.PAWN, chess.WHITE))
            board.set_piece_at(chess.square(file_, rank + 1), chess.Piece(chess.PAWN, chess.BLACK))
        extras = []
        if rng.random() < 0.55:
            extras.append(chess.Piece(rng.choice([chess.KNIGHT, chess.BISHOP, chess.ROOK]), rng.random() < 0.5))
        for _ in range(white_pawns):
            board.set_piece_at(rng.choice(chess.SQUARES[8:56]), chess.Piece(chess.PAWN, chess.WHITE))
        for _ in range(black_pawns):
            board.set_piece_at(rng.choice(chess.SQUARES[8:56]), chess.Piece(chess.PAWN, chess.BLACK))
        for piece in extras:
            board.set_piece_at(rng.choice(chess.SQUARES), piece)
        for colour in (chess.WHITE, chess.BLACK):
            board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(chess.KING, colour))
        board.turn = rng.random() < 0.5
        board.clean_castling_rights()
        if _live(board) and board.occupied.bit_count() >= 5:
            return _fresh(board)


def _in_check_position(rng: random.Random) -> str:
    while True:
        board = chess.Board()
        for _ in range(rng.randint(8, 80)):
            moves = list(board.legal_moves)
            if not moves:
                break
            checks = [m for m in moves if board.gives_check(m)]
            pool = checks if checks and rng.random() < 0.4 else moves
            if rng.random() < 0.25:
                pool = [m for m in pool if board.is_capture(m)] or pool
            board.push(rng.choice(pool))
            if board.is_check() and any(board.legal_moves) and rng.random() < 0.3:
                return _fresh(board)


def _mate_position(rng: random.Random) -> str:
    """A bare king against a heavy-piece attack, usually mate within a few plies."""
    while True:
        board = chess.Board(None)
        pieces = rng.choice([[chess.QUEEN], [chess.ROOK], [chess.ROOK, chess.ROOK],
                             [chess.QUEEN, chess.ROOK], [chess.QUEEN, chess.BISHOP]])
        loser_king = rng.choice([s for s in chess.SQUARES
                                 if chess.square_file(s) in (0, 7) or chess.square_rank(s) in (0, 7)])
        board.set_piece_at(loser_king, chess.Piece(chess.KING, chess.BLACK))
        board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(chess.KING, chess.WHITE))
        for kind in pieces:
            board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(kind, chess.WHITE))
        if rng.random() < 0.3:  # a defender for the lone king to take or hide behind
            board.set_piece_at(rng.choice(chess.SQUARES[8:56]), chess.Piece(chess.PAWN, chess.BLACK))
        board.turn = rng.random() < 0.85
        board.clean_castling_rights()
        if _live(board) and board.occupied.bit_count() >= 4:
            return _fresh(board)


def _entombed_position(rng: random.Random) -> tuple[str, list[str]]:
    """Variations on the review position: an entombed bishop, kings and pawns."""
    if rng.random() < 0.12:
        return REVIEW_PARENT, []
    while True:
        board = chess.Board(None)
        board.set_piece_at(chess.H1, chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(chess.G1, chess.Piece(chess.BISHOP, chess.WHITE))
        for sq in (chess.F2, chess.H2):
            board.set_piece_at(sq, chess.Piece(chess.PAWN, chess.WHITE))
        for sq in (chess.F3, chess.H3):
            board.set_piece_at(sq, chess.Piece(chess.PAWN, chess.BLACK))
        board.set_piece_at(rng.choice([chess.E1, chess.E2, chess.F1, chess.D1, chess.D2, chess.E3]),
                           chess.Piece(chess.KING, chess.BLACK))
        for _ in range(rng.randint(0, 3)):  # far-away pawns that give the side to move spare moves
            sq = chess.square(rng.randint(0, 3), rng.randint(1, 6))
            board.set_piece_at(sq, chess.Piece(chess.PAWN, rng.random() < 0.5))
        if rng.random() < 0.3:
            board.set_piece_at(chess.square(rng.randint(0, 4), rng.randint(2, 5)),
                               chess.Piece(rng.choice([chess.KNIGHT, chess.BISHOP]), rng.random() < 0.5))
        board.turn = rng.random() < 0.5
        if rng.random() < 0.5:
            board = board.mirror()  # the same pattern for the other colour
        board.clean_castling_rights()
        if _live(board):
            return _fresh(board), []


def _fifty_move_position(rng: random.Random) -> str:
    while True:
        board = chess.Board(None)
        board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(chess.KING, chess.BLACK))
        for _ in range(rng.randint(1, 3)):
            kind = rng.choice([chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT])
            board.set_piece_at(rng.choice(chess.SQUARES), chess.Piece(kind, rng.random() < 0.5))
        if rng.random() < 0.5:
            board.set_piece_at(rng.choice(chess.SQUARES[8:56]), chess.Piece(chess.PAWN, rng.random() < 0.5))
        board.turn = rng.random() < 0.5
        board.halfmove_clock = rng.randint(90, 99)
        board.clean_castling_rights()
        if _live(board):
            return _fresh(board)


def _repetition_case(rng: random.Random) -> tuple[str, list[str]]:
    """A root reached after both sides shuffled pieces, so positions repeat."""
    while True:
        if rng.random() < 0.5:  # a sparse ending, where pieces shuffle and repeat most
            board = chess.Board(_fifty_move_position(rng))
            board.halfmove_clock = rng.randint(0, 6)
        else:
            board = _playout(rng, rng.randint(6, 60))
        if not _live(board) or board.is_check():
            continue
        start_fen = board.fen()
        moves: list[chess.Move] = []
        ok = True
        for _ in range(2):  # two reversible moves, one for each side
            quiet = [m for m in board.legal_moves
                     if not board.is_capture(m) and not m.promotion
                     and board.piece_type_at(m.from_square) != chess.PAWN
                     and not board.is_castling(m)]
            if not quiet:
                ok = False
                break
            move = rng.choice(quiet)
            moves.append(move)
            board.push(move)
        if not ok:
            continue
        forward = list(moves)
        sequence = []
        for _ in range(rng.randint(1, 3)):
            sequence += forward + [chess.Move(m.to_square, m.from_square) for m in forward]
        sequence = sequence[: rng.randint(3, len(sequence))]
        replay = chess.Board(start_fen)
        history = []
        for m in sequence:
            if m not in replay.legal_moves:
                break
            replay.push(m)
            history.append(m.uci())
        if len(history) >= 4 and _live(replay):
            return start_fen, history


def _case(category, selective, fen, moves, depth, nodes, evaluator="classic"):
    return {"category": category, "selective": selective, "fen": fen, "moves": moves,
            "depth": depth, "nodes": nodes, "evaluator": evaluator}


_MATERIAL = {chess.PAWN: 100, chess.KNIGHT: 320, chess.BISHOP: 330, chess.ROOK: 500, chess.QUEEN: 900}


def material(board: chess.Board) -> int:
    """The crude evaluator behind ``--evaluator material``: piece values, side to move first."""
    return sum(value * (len(board.pieces(kind, board.turn)) - len(board.pieces(kind, not board.turn)))
               for kind, value in _MATERIAL.items())


def generate(seed: int = SEED, scale: float = 1.0, selective: bool = True,
             max_depth: int = 6) -> list[dict]:
    """Seeded cases. ``max_depth`` caps depths (the tests use a lower cap)."""
    counts = SELECTIVE_COUNTS if selective else OFF_COUNTS
    cases = []
    for name, full in counts.items():
        count = max(1, round(full * scale))
        rng = random.Random(f"{seed}/{selective}/{name}")
        for i in range(count):
            nodes = depth = 0
            moves: list[str] = []
            if name in ("zugzwang", "off-endgame"):
                fen = _zugzwang_position(rng)
                depth = rng.randint(3, max_depth)
                if rng.random() < 0.3:
                    depth, nodes = 0, rng.choice([800, 3000, 12000])
            elif name == "in-check":
                fen = _in_check_position(rng)
                depth = rng.randint(2, min(5, max_depth))
            elif name == "mate":
                fen = _mate_position(rng)
                depth = rng.randint(3, min(6, max_depth))
            elif name in ("node-budget", "off-node-budget"):
                fen = _fresh(_playout(rng, rng.randint(0, 90), check_bias=0.1))
                if not _live(chess.Board(fen)):
                    fen = chess.STARTING_FEN
                nodes = rng.choice([1, 2, 7, 30, 100, 333, 1000, 2500, 6000])
                if rng.random() < 0.25:
                    depth = rng.randint(2, 5)  # both limits: whichever is reached first
            elif name == "stalemate-trap":
                fen, moves = _entombed_position(rng)
                depth = rng.randint(4, max(4, min(7, max_depth + 1)))
            elif name == "fifty-move":
                fen = _fifty_move_position(rng)
                depth = rng.randint(3, min(6, max_depth))
            elif name == "repetition":
                fen, moves = _repetition_case(rng)
                depth = rng.randint(3, min(6, max_depth))
            elif name.endswith("material-evaluator"):
                board = _playout(rng, rng.randint(0, 80))
                fen = board.fen() if _live(board) else chess.STARTING_FEN
                if rng.random() < 0.5:
                    depth = rng.randint(2, min(5, max_depth))
                else:
                    nodes = rng.choice([50, 400, 2000, 5000])
                cases.append(_case(name, selective, fen, moves, depth, nodes, "material"))
                continue
            else:  # general, off-general
                board = _playout(rng, rng.randint(0, 100))
                fen = board.fen() if _live(board) else chess.STARTING_FEN
                depth = rng.randint(1, min(4, max_depth))
            cases.append(_case(name, selective, fen, moves, depth, nodes))
    return cases


# --------------------------------------------------------------------- running
def python_run(case: dict) -> tuple[list, list]:
    """([move, score, depth, nodes], [null tries, null cutoffs, LMR reductions, re-searches])."""
    board = chess.Board(case["fen"])
    for uci in case["moves"]:
        board.push_uci(uci)
    searcher = Searcher(evaluate=material if case.get("evaluator") == "material" else None,
                        selective=case["selective"])
    result = searcher.search(board, depth=case["depth"] or None, nodes=case["nodes"] or None)
    return ([result.move.uci(), result.score, result.depth, result.nodes],
            [searcher.null_tries, searcher.null_cutoffs, searcher.lmr_reductions, searcher.lmr_researches])


def python_search(case: dict) -> list:
    return python_run(case)[0]


def python_results(cases: list[dict], workers: int, stats: list | None = None) -> list[list]:
    """Python rows; if ``stats`` is a list, the selective-technique counters are appended to it."""
    if workers <= 1:
        runs = [python_run(case) for case in cases]
    else:
        with ProcessPoolExecutor(workers) as pool:
            runs = list(pool.map(python_run, cases, chunksize=8))
    if stats is not None:
        stats.extend(counters for _, counters in runs)
    return [row for row, _ in runs]


def build_check(output: Path) -> Path | None:
    """Compile search_check, or return None if the compiler is missing."""
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        return None
    build = subprocess.run(["sh", "core/tools/build_search_check.sh", str(output)],
                           cwd=REPO_ROOT, capture_output=True, text=True, timeout=300)
    if build.returncode != 0:
        raise RuntimeError(build.stdout + build.stderr)
    return output


def cpp_results(binary: Path, cases: list[dict]) -> list[list]:
    lines = [
        "\t".join([str(int(c["selective"])), str(c["depth"]), str(c["nodes"]), c["fen"],
                   " ".join(c["moves"]), c.get("evaluator", "classic")])
        for c in cases
    ]
    process = subprocess.run([str(binary), "--batch"], input="\n".join(lines) + "\n",
                             capture_output=True, text=True, timeout=3600)
    if process.returncode != 0:
        raise RuntimeError(process.stderr)
    rows = []
    for line in process.stdout.splitlines():
        move, score, depth, nodes = line.split()
        rows.append([move, int(score), int(depth), int(nodes)])
    if len(rows) != len(cases):
        raise RuntimeError(f"expected {len(cases)} results, got {len(rows)}")
    return rows


def compare(cases, python_rows, cpp_rows) -> list[dict]:
    """Every case where the two engines differ in move, score, depth or nodes."""
    return [{"case": case, "python": py, "cpp": cc}
            for case, py, cc in zip(cases, python_rows, cpp_rows) if py != cc]


def digest(cases: list[dict]) -> str:
    return hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()


def parity(workers: int, scale: float, out: Path) -> dict:
    binary = build_check(Path(os.environ.get("TMPDIR", "/tmp")) / "chessbot-search-check")
    if binary is None:
        raise SystemExit("no C++ compiler found (set CXX)")
    sections = {}
    all_ok = True
    for label, selective in (("selective", True), ("selective-off", False)):
        cases = generate(scale=scale, selective=selective)
        counters: list = []
        py, cc = python_results(cases, workers, counters), cpp_results(binary, cases)
        bad = compare(cases, py, cc)
        table = defaultdict(lambda: {"searches": 0, "mismatches": 0, "mate_scores": 0,
                                     "stopped_by_node_budget": 0, "root_in_check": 0,
                                     "searches_with_null_move": 0, "searches_with_lmr": 0})
        for case, row, other, used in zip(cases, py, cc, counters):
            entry = table[case["category"]]
            entry["searches"] += 1
            entry["mismatches"] += row != other
            entry["mate_scores"] += abs(row[1]) > MATE_BOUND
            entry["stopped_by_node_budget"] += bool(case["nodes"]) and row[3] >= case["nodes"]
            board = chess.Board(case["fen"])
            for uci in case["moves"]:
                board.push_uci(uci)
            entry["root_in_check"] += board.is_check()
            entry["searches_with_null_move"] += used[0] > 0
            entry["searches_with_lmr"] += used[2] > 0
        sections[label] = {
            "searches": len(cases),
            "mismatches": len(bad),
            "by_category": dict(table),
            "cases_sha256": digest(cases),
            "first_mismatches": bad[:5],
        }
        all_ok &= not bad
        print(f"{label}: {len(cases)} searches, {len(bad)} mismatches", flush=True)
    report = {"seed": SEED, "scale": scale, "compared": ["move", "score", "depth", "nodes"],
              "reference": "Searcher(selective=...) on the same position and history",
              **sections}
    out.mkdir(parents=True, exist_ok=True)
    (out / "parity.json").write_text(json.dumps(report, indent=2) + "\n")
    if not all_ok:
        raise SystemExit("parity FAILED: see results/core-selective-v1/parity.json")
    return report


def baseline(binary: Path, out: Path) -> dict:
    """Selective switch off: the same move, score, depth and nodes as the build from main."""
    check = build_check(Path(os.environ.get("TMPDIR", "/tmp")) / "chessbot-search-check")
    if check is None:
        raise SystemExit("no C++ compiler found (set CXX)")
    cases = [dict(c, selective=False)
             for c in generate(selective=True) + generate(selective=False) if c["evaluator"] == "classic"]
    commands = []
    for case in cases:
        position = f"fen {case['fen']}" + (" moves " + " ".join(case["moves"]) if case["moves"] else "")
        limits = (f"depth {case['depth']} " if case["depth"] else "") + (f"nodes {case['nodes']}" if case["nodes"] else "")
        commands += [f"position {position}", f"go {limits}"]
    run = subprocess.run([str(binary)], input="\n".join([*commands, "quit", ""]), capture_output=True,
                         text=True, timeout=7200)
    lines = [line.split() for line in run.stdout.splitlines() if line.startswith(("info", "bestmove"))]
    if len(lines) != 2 * len(cases):
        raise SystemExit(f"expected {2 * len(cases)} answers from {binary}, got {len(lines)}")
    old = []
    for info, best in zip(lines[0::2], lines[1::2]):
        value = int(info[info.index("score") + 2])
        if info[info.index("score") + 1] == "mate":  # full moves in UCI, plies in the search
            value = MATE - (2 * value - 1) if value > 0 else -MATE - 2 * value
        old.append([best[1], value, int(info[info.index("depth") + 1]), int(info[info.index("nodes") + 1])])
    new = cpp_results(check, cases)
    differences = [(c, o, n) for c, o, n in zip(cases, old, new)
                   if o != [n[0], n[1], n[2], n[3]]]
    report = {"binary": "UCI build of the core at ec198c8", "searches": len(cases),
              "compared": ["move", "score", "depth", "nodes"],
              "differences": len(differences), "cases_sha256": digest(cases)}
    out.mkdir(parents=True, exist_ok=True)
    (out / "baseline.json").write_text(json.dumps(report, indent=2) + "\n")
    if differences:
        raise SystemExit(f"baseline FAILED: {len(differences)} differences, first: {differences[0]}")
    return report


# ----------------------------------------------------------------- the match
def _elo(score: float) -> float:
    score = min(max(score, 1e-9), 1 - 1e-9)
    return -400 * math.log10(1 / score - 1)


def _play_game(job):
    """One game between two search_check configurations. Returns the result for White."""
    binary, opening, a_is_white, nodes = job
    board = chess.Board()
    for uci in opening:
        board.push_uci(uci)
    played = list(opening)
    first = subprocess.Popen([binary, "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        while not board.is_game_over(claim_draw=True) and len(played) < 400:
            a_to_move = board.turn == chess.WHITE if a_is_white else board.turn == chess.BLACK
            line = "\t".join([str(int(a_to_move)), "0", str(nodes), chess.STARTING_FEN, " ".join(played)])
            first.stdin.write(line + "\n")
            first.stdin.flush()
            move = first.stdout.readline().split()[0]
            if chess.Move.from_uci(move) not in board.legal_moves:
                return 0.0 if a_to_move else 1.0  # an illegal move loses
            board.push_uci(move)
            played.append(move)
    finally:
        first.stdin.close()
        first.wait()
    outcome = board.outcome(claim_draw=True)
    white = 0.5 if outcome is None or outcome.winner is None else float(outcome.winner)
    return white if a_is_white else 1 - white


def match(games: int, nodes: int, workers: int, out: Path) -> dict:
    from chessbot.arena.openings import select_openings

    binary = build_check(Path(os.environ.get("TMPDIR", "/tmp")) / "chessbot-search-check")
    if binary is None:
        raise SystemExit("no C++ compiler found (set CXX)")
    openings = select_openings(games // 2, SEED)
    # "a" is the selective side; selection by the first field of each line (1 = selective).
    jobs = [(str(binary), opening, colour, nodes) for opening in openings for colour in (True, False)]
    with ProcessPoolExecutor(workers) as pool:
        scores = list(pool.map(_play_game, jobs, chunksize=4))
    wins, draws = sum(s == 1 for s in scores), sum(s == 0.5 for s in scores)
    losses = len(scores) - wins - draws
    mean = sum(scores) / len(scores)
    # Paired by opening: the two colours of one opening form one sample.
    pairs = [scores[i] + scores[i + 1] for i in range(0, len(scores), 2)]
    pair_mean = sum(pairs) / len(pairs)
    spread = (sum((p - pair_mean) ** 2 for p in pairs) / (len(pairs) - 1)) ** 0.5
    half = 1.96 * spread / math.sqrt(len(pairs)) / 2
    low, high = mean - half, mean + half
    report = {"games": len(scores), "nodes_per_move": nodes, "wins_draws_losses": [wins, draws, losses],
              "score": mean, "elo": _elo(mean), "elo_95": [_elo(low), _elo(high)],
              "note": "core selective vs core full-width; ratings are relative to this repository's engines"}
    out.mkdir(parents=True, exist_ok=True)
    (out / "match.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["parity", "baseline", "match"])
    parser.add_argument("--binary", type=Path, help="UCI core built from main, for baseline")
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--games", type=int, default=256)
    parser.add_argument("--nodes", type=int, default=20_000)
    parser.add_argument("--out", type=Path, default=RESULTS)
    args = parser.parse_args()
    if args.step == "parity":
        report = parity(args.workers, args.scale, args.out)
    elif args.step == "baseline":
        report = baseline(args.binary, args.out)
    else:
        report = match(args.games, args.nodes, args.workers, args.out)
    print(json.dumps({k: v for k, v in report.items() if k != "first_mismatches"}, indent=2)[:4000])


if __name__ == "__main__":
    main()

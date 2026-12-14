"""Record default-search results for a reproducible set of chess positions.

Run from the repository root with ``python scripts/record_engine_golden.py``.
The test reads the generated JSON; it never invokes this script.

Constants of the default search that the records reach (issue #115): the
"qcheck" positions are found by a seeded search (``_qcheck_positions``) for
boards where the default search gives a different result when
``_MAX_QCHECK_PLIES`` is 5 instead of 6, so lowering that constant fails the
test. No other search constant is pinned by a dedicated search here; they are
covered only as far as the other categories happen to reach them.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess

import chessbot.engine.search as search_module
from chessbot.engine.search import Searcher


OUTPUT = Path(__file__).resolve().parent.parent / "tests/data/engine_golden.json"
NODE_BUDGET = 500
SEED = 54
QCHECK_SEED = 115
QCHECK_COUNT = 4
EXPECTED_ROWS = 149 + QCHECK_COUNT

SPARSE_FENS = (
    "4k3/8/8/8/8/8/3P4/4K2R w K - 0 1",
    "4k3/8/8/8/8/8/3P4/R3K3 w Q - 0 1",
    "4k3/8/8/8/8/3p4/8/R3K3 b Q - 0 1",
    "4k3/8/8/8/8/8/3P4/4K1N1 w - - 0 1",
    "4k3/8/8/8/8/3p4/8/4K1N1 b - - 0 1",
    "4k3/8/8/8/8/8/3P4/3QK3 w - - 0 1",
)

CHECK_FENS = (
    "4k3/8/8/8/8/8/4r3/R3K3 w Q - 0 1",
    "4k3/8/8/8/8/4q3/8/R3K3 w Q - 0 1",
    "4k3/8/8/8/8/8/4R3/4K3 b - - 0 1",
    "4k3/4R3/8/8/8/8/8/4K3 b - - 0 1",
    "4k3/8/8/8/Q7/8/8/4K3 b - - 0 1",
    "4k3/8/8/8/4Q3/8/8/4K3 b - - 0 1",
)

MATE_FENS = (
    "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
    "k7/8/2K5/8/8/8/8/7R w - - 0 1",
    "1k6/8/1K6/8/8/8/R7/8 w - - 0 1",
)


def _play(start_fen: str, moves: list[str]) -> chess.Board:
    board = chess.Board(start_fen)
    for uci in moves:
        board.push_uci(uci)
    return board


def _random_line(rng: random.Random, start_fen: str, plies: int) -> list[str]:
    board = chess.Board(start_fen)
    moves = []
    for _ in range(plies):
        assert board.is_valid(), (start_fen, moves)
        if board.is_game_over():
            break
        move = rng.choice(sorted(board.legal_moves, key=chess.Move.uci))
        moves.append(move.uci())
        board.push(move)
    return moves


def _search_default(board: chess.Board, depth: int) -> tuple:
    result = Searcher().search(board, depth=depth)
    return result.move, result.score, result.nodes


def _qcheck_positions() -> list[str]:
    """Seeded search for boards that reach the sixth quiescence check ply.

    Random boards with two kings and 3 to 8 other pieces (mostly queens and
    rooks, which make long chains of checks). A board qualifies when a depth-2
    default search differs with ``_MAX_QCHECK_PLIES`` lowered from 6 to 5.
    """
    rng = random.Random(QCHECK_SEED)
    kinds = (chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.QUEEN, chess.ROOK)
    found: list[str] = []
    original = search_module._MAX_QCHECK_PLIES
    assert original == 6, original
    while len(found) < QCHECK_COUNT:
        board = chess.Board(None)
        squares = rng.sample(range(64), 2 + rng.randint(3, 8))
        board.set_piece_at(squares[0], chess.Piece(chess.KING, chess.WHITE))
        board.set_piece_at(squares[1], chess.Piece(chess.KING, chess.BLACK))
        for square in squares[2:]:
            board.set_piece_at(square, chess.Piece(rng.choice(kinds), rng.random() < 0.5))
        board.turn = rng.random() < 0.5
        if not board.is_valid() or board.is_game_over():
            continue
        with_six = _search_default(board, 2)
        search_module._MAX_QCHECK_PLIES = 5
        try:
            with_five = _search_default(board, 2)
        finally:
            search_module._MAX_QCHECK_PLIES = original
        if with_six != with_five:
            found.append(board.fen())
    return found


def positions() -> list[dict]:
    rng = random.Random(SEED)
    rows = []

    def add(category: str, start_fen: str, moves: list[str]) -> None:
        board = _play(start_fen, moves)
        if board.is_game_over():
            return
        rows.append({"category": category, "start_fen": start_fen, "moves": moves})

    add("opening", chess.STARTING_FEN, [])

    # Opening lines have short histories; the random group reaches later play.
    for i in range(16):
        add("opening", chess.STARTING_FEN, _random_line(rng, chess.STARTING_FEN, 2 + i % 7))
    for i in range(16):
        add("playout", chess.STARTING_FEN, _random_line(rng, chess.STARTING_FEN, 9 + i % 17))
    for i in range(86):
        fen = SPARSE_FENS[i % len(SPARSE_FENS)]
        moves = _random_line(rng, fen, i // len(SPARSE_FENS))
        while _play(fen, moves).is_game_over():
            moves.pop()
        add("sparse", fen, moves)
    for fen in CHECK_FENS:
        for checked in (chess.Board(fen), chess.Board(fen).mirror()):
            assert checked.is_check() and checked.is_valid(), checked.fen()
            add("check", checked.fen(), [])
    for fen in MATE_FENS:
        for forced_mate in (chess.Board(fen), chess.Board(fen).mirror()):
            assert forced_mate.is_valid(), forced_mate.fen()
            add("mate", forced_mate.fen(), [])

    # The final board has occurred before, but is not yet a threefold draw.
    preludes = (
        [], ["e2e4", "e7e5"], ["d2d4", "d7d5"],
        ["c2c4", "e7e5"], ["g2g3", "d7d5"], ["b2b3", "e7e5"],
        ["e2e4", "c7c5"], ["d2d4", "c7c5"], ["c2c4", "c7c5"],
        ["g2g3", "c7c5"], ["b2b3", "c7c5"], ["e2e4", "e7e6"],
    )
    cycles = (
        ["g1f3", "g8f6", "f3g1", "f6g8"],
        ["b1c3", "b8c6", "c3b1", "c6b8"],
    )
    for i, prelude in enumerate(preludes):
        add("repetition", chess.STARTING_FEN, prelude + cycles[i % 2])

    for fen in _qcheck_positions():
        add("qcheck", fen, [])

    # Each position is unique by its reconstructed board and game history.
    assert len(rows) == EXPECTED_ROWS, len(rows)
    assert len({(row["start_fen"], tuple(row["moves"])) for row in rows}) == len(rows)
    return rows


def main() -> None:
    rows = positions()
    for row in rows:
        board = _play(row["start_fen"], row["moves"])
        results = {}
        # A depth-5 root reaches depth-4 interior nodes where a late quiet
        # move could be reduced. The initial position exercises that case.
        is_initial_position = row["start_fen"] == chess.STARTING_FEN and not row["moves"]
        max_depth = 5 if is_initial_position else 4
        for depth in range(1, max_depth + 1):
            result = Searcher().search(board, depth=depth)
            results[f"depth_{depth}"] = {
                "move": result.move.uci(), "score": result.score,
                "depth": result.depth, "nodes": result.nodes,
            }
        result = Searcher().search(board, nodes=NODE_BUDGET)
        results[f"nodes_{NODE_BUDGET}"] = {
            "move": result.move.uci(), "score": result.score,
            "depth": result.depth, "nodes": result.nodes,
        }
        row["results"] = results
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    contents = ["{", f'  "seed": {SEED},', f'  "node_budget": {NODE_BUDGET},', '  "positions": [']
    contents.extend(
        "    " + json.dumps(row, separators=(",", ":")) + ("," if i < len(rows) - 1 else "")
        for i, row in enumerate(rows)
    )
    contents.extend(["  ]", "}"])
    OUTPUT.write_text("\n".join(contents) + "\n")
    print(f"Wrote {len(rows)} positions to {OUTPUT}")


if __name__ == "__main__":
    main()

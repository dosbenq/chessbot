"""Check the compiled baseline against python-chess and the Python engine."""

from __future__ import annotations

import os
import random
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

import chess
import chess.engine
import pytest

from chessbot.engine import evaluate
from chessbot.engine.search import Searcher


REPO_ROOT = Path(__file__).resolve().parents[1]
PERFT_POSITIONS = {
    "start": chess.STARTING_FEN,
    "open-castles": "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1",
    "castle-through-check": "4k2r/8/8/8/2b5/8/8/R3K2R w KQk - 0 1",
    "castle-out-of-check": "4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1",
    "en-passant": "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
    "en-passant-discovered-rook": "4k3/8/8/r4pPK/8/8/8/8 w - f6 0 2",
    "en-passant-file-pin": "k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
    "en-passant-evasion": "8/8/8/4k3/3Pp3/8/8/4K3 b - d3 0 2",
    "quiet-promotion": "7k/P7/8/8/8/8/7p/K7 w - - 0 1",
    "capture-promotion": "1r5k/P7/8/8/8/8/7p/K7 w - - 0 1",
    "black-promotion": "7k/7P/8/8/8/8/p7/1R5K b - - 0 1",
    "pinned-rook": "k3r3/8/8/8/8/8/4R3/4K3 w - - 0 1",
    "pinned-knight": "k3r3/8/8/8/8/8/4N3/4K3 w - - 0 1",
    "pinned-pawn-capture": "7k/8/8/8/8/2b5/3P4/4K3 w - - 0 1",
    "double-check": "k3r3/8/8/8/1b6/8/8/4K3 w - - 0 1",
    "interposition": "4r1k1/8/8/8/8/2B5/5N2/4K3 w - - 0 1",
    "king-unmasks-check": "4r1k1/8/8/8/8/8/4K3/8 w - - 0 1",
    "checkmate": "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1",
    "stalemate": "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1",
    "pawn-ending": "8/3K4/8/8/3k1P2/1P1p4/5P2/8 b - - 0 1",
    "knight-ending": "8/4k3/4p3/2n4p/7P/2N5/4P3/4K3 w - - 0 1",
    "rook-ending": "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "opening": "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
}


@pytest.fixture(scope="session")
def core_binary(tmp_path_factory):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    binary = tmp_path_factory.mktemp("core") / "chessbot-core"
    build = subprocess.run(
        ["sh", "core/build.sh", str(binary)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert build.returncode == 0, build.stdout + build.stderr
    return binary


@pytest.fixture
def core_engine(core_binary):
    with chess.engine.SimpleEngine.popen_uci(str(core_binary), timeout=30) as engine:
        yield engine
        engine.quit()


def _commands(binary: Path, commands: list[str]) -> list[str]:
    process = subprocess.run(
        [str(binary)],
        input="\n".join([*commands, "quit", ""]),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert process.returncode == 0, process.stderr
    return process.stdout.splitlines()


def _perft(board: chess.Board, depth: int) -> int:
    if depth == 1:
        return board.legal_moves.count()
    count = 0
    for move in board.legal_moves:
        board.push(move)
        count += _perft(board, depth - 1)
        board.pop()
    return count


@pytest.mark.parametrize("case", PERFT_POSITIONS)
def test_perft_and_legal_move_order(core_binary, case):
    fen = PERFT_POSITIONS[case]
    board = chess.Board(fen)
    assert board.is_valid(), fen
    position = "startpos" if case == "start" else f"fen {fen}"
    legal, leaves = _commands(core_binary, [f"position {position}", "legal", "perft 4"])
    assert legal.split() == ["legal", *(move.uci() for move in board.legal_moves)]
    assert leaves == f"perft {_perft(board, 4)}"


def _evaluation_positions(count: int) -> Iterator[chess.Board]:
    rng = random.Random(56)
    # Include extra promoted material to exercise the taper's phase cap.
    seeds = [
        *PERFT_POSITIONS.values(),
        "rnbqkbnr/pppppppp/8/8/8/8/PPPQPPPP/RNBQKBNR w KQkq - 0 1",
    ]
    seen = set()
    for fen in seeds:
        board = chess.Board(fen)
        seen.add(board.fen().rsplit(maxsplit=2)[0])
        yield board

    game = 0
    while len(seen) < count:
        # Real starting positions exercise middlegame phases. The rule test
        # positions also seed playouts that quickly reach sparse endings.
        seed = chess.STARTING_FEN if game % 2 == 0 else seeds[game // 2 % len(seeds)]
        game += 1
        board = chess.Board(seed)
        for _ in range(96):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
            key = board.fen().rsplit(maxsplit=2)[0]
            if key in seen:
                continue
            seen.add(key)
            yield board.copy(stack=False)
            if len(seen) == count:
                return


def test_static_evaluation_matches_on_10000_positions(core_binary):
    positions = [
        (board.fen(en_passant="fen"), evaluate(board))
        for board in _evaluation_positions(10_000)
    ]
    assert len(positions) == 10_000
    commands = [command for fen, _ in positions for command in (f"position fen {fen}", "eval")]
    scores = _commands(core_binary, commands)
    for (fen, score), result in zip(positions, scores, strict=True):
        assert result == f"eval {score}", fen


SEARCH_POSITIONS = [
    pytest.param(chess.STARTING_FEN, 3, id="start"),
    pytest.param(PERFT_POSITIONS["opening"], 2, id="opening"),
    pytest.param(PERFT_POSITIONS["en-passant-evasion"], 3, id="en-passant-evasion"),
    pytest.param(PERFT_POSITIONS["capture-promotion"], 3, id="promotions"),
    pytest.param("k7/8/1nK5/8/8/8/8/1Q6 w - - 0 1", 1, id="horizon-stalemate"),
    pytest.param("7r/p1pk2pp/8/2P5/8/3b4/5r2/K7 w - - 0 29", 1, id="stalemate-after-evasion"),
    pytest.param("4k3/8/8/8/8/8/8/Q3K3 w - - 99 80", 2, id="fifty-move-rule"),
    pytest.param("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 99 80", 1, id="mate-on-hundredth-ply"),
    pytest.param("k7/2K5/8/8/8/8/8/7R b - - 1 1", 3, id="being-mated"),
    pytest.param("4k3/8/8/8/8/8/8/3BK3 w - - 0 1", 3, id="insufficient-material"),
    pytest.param("1K6/8/8/3R4/7R/8/8/1k6 w - - 0 1", 6, id="mate-distance-after-table-probe"),
    pytest.param("8/5k2/8/8/8/7R/4R3/2K5 w - - 0 1", 5, id="mate-distance-after-table-store"),
    pytest.param(PERFT_POSITIONS["pawn-ending"], 8, id="transposition-table-bounds"),
]


def _play(engine, board, limit):
    result = engine.play(board, limit, info=chess.engine.INFO_ALL)
    assert result.move in board.legal_moves
    return result


def _score(result):
    return result.info["score"].relative


@pytest.mark.parametrize("fen,depth", SEARCH_POSITIONS)
def test_depth_search_matches_baseline(core_engine, fen, depth):
    board = chess.Board(fen)
    expected = Searcher().search(board, depth=depth)
    result = _play(core_engine, board, chess.engine.Limit(depth=depth))
    score = chess.engine.Cp(expected.score)
    if expected.mate_in is not None:
        score = chess.engine.Mate(expected.mate_in)
    assert _score(result) == score
    assert result.move == expected.move
    assert result.info["depth"] == depth


def test_repetition_depends_on_uci_move_history(core_engine):
    board = chess.Board("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1")
    for move in ("e8d8", "e1d1", "d8e8", "d1e1"):
        board.push_uci(move)
    limit = chess.engine.Limit(depth=3)
    with_history = _play(core_engine, board, limit)
    assert with_history.move == chess.Move.from_uci("e8d8")
    assert _score(with_history) == chess.engine.Cp(0)
    without_history = _play(core_engine, board.copy(stack=False), limit)
    assert _score(without_history).score() < -500


@pytest.mark.parametrize("budget", [1, 100, 2_000])
def test_node_search_is_deterministic_and_keeps_last_complete_depth(core_engine, budget):
    board = chess.Board()
    for move in ("e2e4", "e7e5", "g1f3", "b8c6"):
        board.push_uci(move)
    limit = chess.engine.Limit(nodes=budget)
    first = _play(core_engine, board, limit)
    depth = first.info["depth"]
    expected = Searcher().search(board, nodes=budget)
    assert first.move == expected.move
    assert _score(first) == chess.engine.Cp(expected.score)
    assert depth == expected.depth

    depth_one = _play(core_engine, board, chess.engine.Limit(depth=1))
    assert first.info["nodes"] <= max(budget, depth_one.info["nodes"])
    if budget == 1:
        assert depth == 1
        assert first.info["nodes"] == depth_one.info["nodes"]

    completed = _play(core_engine, board, chess.engine.Limit(depth=depth))
    assert first.move == completed.move
    assert _score(first) == _score(completed)
    next_depth = _play(core_engine, board, chess.engine.Limit(depth=depth + 1))
    assert next_depth.info["nodes"] > budget
    repeat = _play(core_engine, board, limit)
    assert repeat.move == first.move
    assert _score(repeat) == _score(first)
    assert repeat.info["depth"] == depth
    assert repeat.info["nodes"] == first.info["nodes"]


REJECTED_POSITIONS = {
    "five-field-fen": "position fen 4k3/8/8/8/8/8/8/4K2R w K - 0",
    "illegal-move": "position startpos moves e2e5",
    "illegal-move-after-legal-ones": "position startpos moves e2e4 e7e5 e1e3",
    "bad-fen-field": "position fen 4k3/8/8/8/8/8/8/4K2R w K z9 0 1",
}


@pytest.mark.parametrize("case", REJECTED_POSITIONS)
def test_rejected_position_leaves_no_playable_position(core_binary, case):
    lines = _commands(
        core_binary,
        [
            "position startpos moves e2e4 e7e5",
            REJECTED_POSITIONS[case],
            "go depth 1",
            "legal",
            "position startpos",
            "go depth 1",
        ],
    )
    first_go = lines.index("bestmove 0000")
    assert any(line.startswith("info string") for line in lines[:first_go])
    # Nothing was searched or listed for the rejected position, and the next
    # valid position works again.
    assert not any(line.startswith(("info depth", "legal ")) for line in lines[: first_go + 1])
    assert lines[-1].startswith("bestmove ") and lines[-1] != "bestmove 0000"


CAPTURED_CORNER_ROOKS = {
    "black-queenside": ("r3k3/8/8/8/8/8/6B1/4K3 w q - 0 1", "g2a8"),
    "black-kingside": ("4k2r/8/8/8/8/8/1B6/4K3 w k - 0 1", "b2h8"),
    "white-queenside": ("4k3/6b1/8/8/8/8/8/R3K3 b Q - 0 1", "g7a1"),
    "white-kingside": ("4k3/1b6/8/8/8/8/8/4K2R b K - 0 1", "b7h1"),
}


@pytest.mark.parametrize("case", CAPTURED_CORNER_ROOKS)
def test_castling_right_is_lost_when_the_rook_is_captured_at_home(core_binary, case):
    fen, capture = CAPTURED_CORNER_ROOKS[case]
    board = chess.Board(fen)
    board.push_uci(capture)
    assert not any(board.is_castling(move) for move in board.legal_moves)
    legal = _commands(core_binary, [f"position fen {fen} moves {capture}", "legal"])[-1]
    assert legal.split() == ["legal", *(move.uci() for move in board.legal_moves)]


def _playout_positions(count: int, seed: int) -> list[str]:
    rng = random.Random(seed)
    found: list[str] = []
    while len(found) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 70)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            found.append(board.fen())
    return found


@pytest.mark.parametrize("limit", ["depth", "nodes"])
def test_search_node_counts_equal_python_on_a_seeded_sample(core_engine, limit):
    value = 3 if limit == "depth" else 1_500
    for fen in _playout_positions(30, 5602):
        board = chess.Board(fen)
        expected = Searcher().search(board, **{limit: value})
        result = _play(core_engine, board, chess.engine.Limit(**{limit: value}))
        assert result.move == expected.move, fen
        assert result.info["depth"] == expected.depth, fen
        assert result.info["nodes"] == expected.nodes, fen


# Each root has a capture followed by a four-ply shuffle back to the position
# after the capture, which sits exactly at the edge of the repetition window.
REPETITION_EDGE_POSITIONS = [
    ("8/8/2n2k2/8/r3Q3/5K2/8/8 w - - 0 1", 5),
    ("6r1/5K2/3R4/8/8/3r1k2/8/8 w - - 0 1", 6),
    ("8/b7/6K1/8/2b5/8/1Q6/3k4 b - - 0 1", 6),
    ("5Q2/8/3Kn3/8/2k5/8/8/b7 b - - 0 1", 6),
]


@pytest.mark.parametrize("fen,depth", REPETITION_EDGE_POSITIONS)
def test_repetition_window_reaches_the_position_after_the_last_capture(core_engine, fen, depth):
    board = chess.Board(fen)
    expected = Searcher().search(board, depth=depth)
    result = _play(core_engine, board, chess.engine.Limit(depth=depth))
    assert result.move == expected.move
    assert _score(result) == chess.engine.Cp(expected.score)
    assert result.info["nodes"] == expected.nodes

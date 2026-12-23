"""``FastSearch``: the second search of the compiled core (core/fast_search.cpp, core/fast_position.cpp), off by default.

* Its position code (moves, checks, keys, exchanges) is compared with the engine's Board and with python-chess, move by
  move over random positions, by core/tools/fast_check.cpp.
* The search itself has no reference to equal, so what is checked is what must hold for any search: legal moves with
  every evaluator, forced mates and draws found, exact node limits, the same answer every time, the clock respected.
"""

from __future__ import annotations

import os
import random
import re
import shutil
import subprocess
import time

import chess
import pytest

from chessbot.nn import kb2_reference as K2
from tests.test_core_clock import core_binary  # noqa: F401  (fixture)
from tests.test_core_kb2 import random_q
from tests.test_core_smp import answers, assert_legal, positions
from tests.test_core_uci import REPO_ROOT, run_core

FAST = ["setoption name FastSearch value true", "setoption name Hash value 8", "setoption name EndgameScale value true"]
KEEP = "setoption name KeepHash value true"


def lines(binary, commands):
    return [x for x in run_core(binary, commands) if x.startswith(("info depth", "bestmove"))]


def compiler() -> str:
    name = os.environ.get("CXX") or "c++"
    if shutil.which(name) is None:
        pytest.skip(f"C++ compiler {name!r} is unavailable (set CXX to select one)")
    return name


@pytest.fixture(scope="module")
def nets(tmp_path_factory):
    path = tmp_path_factory.mktemp("nets") / "kb2.bin"
    path.write_bytes(K2.encode(random_q(5)))
    return path


# ------------------------------------------------------------------------------------------------ position code

SPECIAL = [
    "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    "8/8/8/K2pP2r/8/8/8/4k3 w - d6 0 2",  # en passant would open the rank to the rook
    "3k4/3r4/8/3pP3/8/8/8/3K4 w - d6 0 2",
    "8/8/8/2k5/3Pp3/8/8/4K3 b - d3 0 1",  # en passant captures the checking pawn
    "8/P1k5/8/8/8/8/5K1p/8 b - - 0 1",
    "r3k3/1P6/8/8/8/8/6p1/4K2R w Kq - 0 1",
    "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",  # castling that gives check is possible after a king walk
    "5k2/8/8/8/8/8/8/4K2R w K - 0 1",
]


@pytest.mark.parametrize("flags", [[], ["-mbmi2"], ["-fsanitize=address,undefined", "-fno-sanitize-recover=all"]])
def test_position_code_agrees_with_the_board_and_python_chess(tmp_path, flags):
    binary = tmp_path / "fast-check"
    sources = [REPO_ROOT / "core" / name for name in ("tools/fast_check.cpp", "fast_position.cpp", "board.cpp")]
    built = subprocess.run([compiler(), "-std=c++17", "-O2", "-Wall", "-Wextra", "-Wpedantic", "-Werror", *flags,
                            *map(str, sources), "-o", str(binary)], capture_output=True, text=True, check=False)
    if flags and built.returncode:
        pytest.skip(f"the compiler does not support {flags}")
    assert built.returncode == 0, built.stderr
    boards = [chess.Board(fen) for fen in SPECIAL] + positions(60 if flags else 200, seed=61)
    script = "".join(board.fen(en_passant="fen") + "\n" for board in boards)
    done = subprocess.run([str(binary), "2"], input=script, capture_output=True, text=True, timeout=300, check=False)
    if "-mbmi2" in flags and done.returncode < 0:
        pytest.skip("this processor has no BMI2")
    assert done.returncode == 0, done.stdout[-500:] + done.stderr[-500:]
    counts = [int(line.split()[1]) for line in done.stdout.splitlines()]

    def leaves(board: chess.Board) -> int:
        total = 0
        for move in list(board.legal_moves):
            board.push(move)
            total += board.legal_moves.count()
            board.pop()
        return total

    assert counts == [leaves(board) for board in boards]


# ---------------------------------------------------------------------------------------------------- the search

def test_the_option_is_listed_and_off(core_binary):
    assert "option name FastSearch type check default false" in run_core(core_binary, ["uci"])


@pytest.mark.parametrize("extra", [[], [KEEP], [KEEP, "setoption name Threads value 4"]])
@pytest.mark.parametrize("evaluator", ["classic", "kb2"])
def test_every_answer_is_legal(core_binary, nets, evaluator, extra):
    boards = positions(150, seed=62)
    commands = [*FAST, *extra, *([f"setoption name EvalFile value {nets}"] if evaluator == "kb2" else []), "isready"]
    assert_legal(boards, answers(core_binary, commands, boards, "go nodes 3000"))


def test_node_and_depth_limits_are_exact(core_binary):
    out = lines(core_binary, [*FAST, "position startpos", "go nodes 20000", "go depth 7", "go nodes 1"])
    assert " nodes 20000" in out[0]
    assert out[2].startswith("info depth 7 ")
    assert out[4].startswith("info depth 1 ")  # the first iteration always ends


@pytest.mark.parametrize("fen", [
    "4k3/4R3/8/8/8/8/8/4K3 w - - 0 1",  # the side that has just moved is in check
    "8/8/8/8/8/8/8/4K2R w - - 0 1",  # no black king
    "8/8/8/8/8/8/8/k6r w - - 0 1",  # no white king
    "k7/2K5/8/8/8/8/8/KQ6 w - - 0 1",  # two white kings
    "QQQQ4/QQQQ4/QQQQ4/QQQQ4/8/8/6pp/K5bk w - - 0 1",  # more queens than promotions allow
    "P3k3/8/8/8/8/8/8/p3K3 w - - 0 1",  # pawns on the first and last rank
])
def test_a_board_that_no_game_can_reach_goes_to_the_first_search(core_binary, fen):
    ask = [f"position fen {fen}", "go depth 1"]
    without = [x for x in FAST if "FastSearch" not in x]
    assert lines(core_binary, [*FAST, *ask]) == lines(core_binary, [*without, *ask])


def test_the_same_question_gets_the_same_answer(core_binary):
    ask = ["position startpos moves e2e4 c7c5", "go nodes 30000"]
    other = ["position startpos moves d2d4", "go nodes 30000"]
    first = lines(core_binary, [*FAST, *ask])
    assert lines(core_binary, [*FAST, *ask]) == first
    assert lines(core_binary, [*FAST, *other, *ask])[2:] == first  # nothing is kept without KeepHash
    kept = lines(core_binary, [*FAST, KEEP, *other, *ask])
    assert kept[2:] != first
    assert lines(core_binary, [*FAST, KEEP, *other, "ucinewgame", *ask])[2:] == first


@pytest.mark.parametrize("fen, moves, move, nodes", [
    ("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", 1, "d1d8", 200_000),
    ("7k/6pp/8/6N1/8/8/8/K2Q4 w - - 0 1", 3, None, 200_000),  # a smothered mate or quicker
    ("r2qkb1r/pp2nppp/3p4/2pNN1B1/2BnP3/3P4/PPP2PPP/R2bK2R w KQkq - 1 1", 2, "d5f6", 200_000),
    # A rook given up for a zugzwang: what the pruning is worst at. The tuned search needs about 370,000 nodes.
    ("kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1", 2, "a1a6", 1_000_000),
])
def test_mates_are_found_and_counted(core_binary, fen, moves, move, nodes):
    info, best = lines(core_binary, [*FAST, f"position fen {fen}", f"go nodes {nodes}"])
    found = re.search(r"score mate (\d+)", info)
    assert found and int(found[1]) <= moves
    if move:
        assert best == f"bestmove {move}"
        assert int(found[1]) == moves


def test_the_side_that_is_lost_sees_the_mate_coming(core_binary):
    info, _ = lines(core_binary, [*FAST, "position fen 7k/8/5K2/8/8/8/8/6Q1 b - - 0 1", "go nodes 50000"])
    assert re.search(r"score mate -\d+", info)


def test_draws(core_binary):
    # A perpetual check saves the side that is far behind.
    info, best = lines(core_binary, [*FAST, "position fen 5rk1/5p1p/8/4Q3/8/8/qr4PP/7K w - - 0 1", "go nodes 100000"])
    assert "score cp 0 " in info and best == "bestmove e5g5"
    # Bare kings, and a fifty-move count that no move can reset in time.
    for fen in ("8/8/4k3/8/8/3K4/8/8 w - - 0 1", "8/8/4k3/8/8/3K4/7R/8 w - - 99 80"):
        info, _ = lines(core_binary, [*FAST, f"position fen {fen}", "go nodes 20000"])
        assert "score cp 0 " in info
    # The position before last would come back for the third time: with a queen more, do something else.
    moves = ["e2e4", "e7e5", "d1h5", "b8c6", "h5h4", "c6b8", "h4h5", "b8c6", "h5h4", "c6b8"]
    board = chess.Board()
    for text in moves:
        board.push_uci(text)
    _, best = lines(core_binary, [*FAST, "position startpos moves " + " ".join(moves), "go nodes 50000"])
    board.push_uci(best.split()[1])
    assert not board.is_repetition(3)


def test_the_clock_is_respected(core_binary, nets):
    options = [*FAST, KEEP, "setoption name ClockSearch value true", f"setoption name EvalFile value {nets}", "isready"]
    for threads in (1, 4):
        begin = time.monotonic()
        out = run_core(core_binary, [*options, f"setoption name Threads value {threads}", "position startpos",
                                     "go movetime 400", "go wtime 3000 btime 3000 winc 0 binc 0"])
        assert sum(x.startswith("bestmove") for x in out) == 2
        assert time.monotonic() - begin < 4.0  # 0.4 s, at most 0.6 s of the 3 s, and generous room for a busy machine


def test_a_forced_move_is_played_at_once(core_binary):
    begin = time.monotonic()
    out = run_core(core_binary, [*FAST, "setoption name ClockSearch value true", "position fen 7k/5Q2/8/8/8/8/8/K7 w - - 0 1",
                                 "position fen k7/8/8/8/8/8/1r6/K7 w - - 0 1", "go wtime 600000 btime 600000"])
    assert out[-1] == "bestmove a1b2"
    assert time.monotonic() - begin < 5


@pytest.mark.parametrize("flags", ["-fsanitize=address,undefined -fno-sanitize-recover=all -D_GLIBCXX_ASSERTIONS -DCORE_CHECK_EVAL_STATE",
                                   "-fsanitize=thread"])
def test_sanitizers(tmp_path, nets, flags):
    compiler()
    binary = tmp_path / "core"
    env = {**os.environ, "CORE_EXTRA_FLAGS": f"-O1 -g {flags}"}
    built = subprocess.run(["sh", str(REPO_ROOT / "core" / "build.sh"), str(binary)], capture_output=True, text=True, env=env, check=False)
    if built.returncode:
        pytest.skip("the compiler has no such sanitizer")
    threads = 4 if "thread" in flags else 1
    script = [*FAST, KEEP, f"setoption name Threads value {threads}", f"setoption name EvalFile value {nets}"]
    rng = random.Random(63)
    for board in rng.sample(positions(40, seed=64), 12):
        script += [f"position fen {board.fen()}", "go nodes 4000"]
    done = subprocess.run([str(binary)], input="\n".join([*script, "quit", ""]), capture_output=True, text=True, timeout=300, check=False)
    assert done.returncode == 0 and "Sanitizer" not in done.stderr, done.stderr[-2000:]
    assert done.stdout.count("bestmove") == 12

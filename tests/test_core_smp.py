"""Lazy SMP ("Lichess mode", AGENTS.md): the ``Threads`` option of the compiled core.

* ``Threads`` 1 (the default) is the single-threaded search, bit for bit: the same lines at fixed nodes and depth
  (``test_core_clock.py`` and the golden/parity suites cover the rest of "unchanged").
* ``Threads`` above 1 is not deterministic, so nothing here compares moves between runs. What is checked is that
  every answer is a legal move, over hundreds of searches with every kind of evaluator (classic, the integer
  network, kb2), that a mate in one is found, that the clock is respected, that the process ends cleanly, and,
  with a ThreadSanitizer build when the compiler has one, that there is no data race.

A node limit applies to the main thread; the ``nodes`` of the ``info`` line is the sum over all threads.
"""

from __future__ import annotations

import os
import random
import re
import shutil
import subprocess
import time
from pathlib import Path

import chess
import pytest

from chessbot.nn import kb2_reference as K2
from tests.test_core_clock import core_binary  # noqa: F401  (fixture)
from tests.test_core_kb2 import random_q
from tests.test_core_uci import REPO_ROOT, run_core

SEARCH_OPTIONS = ["Selective", "QsSee", "Rfp", "Futility", "CheckExt", "LmrLog", "NullDynamic", "Pvs", "SeeOrder",
                  "EndgameScale", "QsTt", "Lmp", "HistoryMalus", "CounterMove", "ContHistory", "ThreatOrder"]


def positions(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    found = []
    while len(found) < count:
        board = chess.Board()
        for _ in range(rng.randint(0, 90)):
            moves = list(board.legal_moves)
            if not moves or board.is_game_over():
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            found.append(board)
    return found


def setup_commands(threads: int, net: Path | None = None, clock: bool = False) -> list[str]:
    commands = [f"setoption name Threads value {threads}", "setoption name Hash value 16"]
    commands += [f"setoption name {name} value true" for name in SEARCH_OPTIONS]
    if net:
        commands.append(f"setoption name EvalFile value {net}")
    if clock:
        commands.append("setoption name ClockSearch value true")
    return [*commands, "isready"]


def answers(binary: Path, commands: list[str], boards: list[chess.Board], go: str, timeout: float = 600) -> list[str]:
    script = list(commands)
    for board in boards:
        script += [f"position fen {board.fen()}", go]
    done = subprocess.run([str(binary)], input="\n".join([*script, "quit"]) + "\n", capture_output=True, text=True,
                          timeout=timeout)
    assert done.returncode == 0, done.stderr
    assert "error" not in done.stdout and "ThreadSanitizer" not in done.stderr, done.stdout[-500:] + done.stderr[-2000:]
    moves = [line.split()[1] for line in done.stdout.splitlines() if line.startswith("bestmove")]
    assert len(moves) == len(boards)
    return moves


def assert_legal(boards, moves):
    for board, move in zip(boards, moves):
        assert chess.Move.from_uci(move) in board.legal_moves, (board.fen(), move)


@pytest.fixture(scope="module")
def nets(tmp_path_factory):
    folder = tmp_path_factory.mktemp("smp-nets")
    from chessbot.lichess.engine import export_shipped_network

    kb2 = folder / "random.kb2.bin"
    kb2.write_bytes(K2.encode(random_q()))
    return export_shipped_network(folder), kb2


def test_threads_option_is_listed_with_default_one(core_binary):
    out = run_core(core_binary, ["uci"])
    assert "option name Threads type spin default 1 min 1 max 16" in out
    bad = run_core(core_binary, ["setoption name Threads value 0", "setoption name Threads value 17", "isready"])
    assert sum("error" in line for line in bad) == 2


def test_one_thread_is_the_single_threaded_search(core_binary):
    boards = positions(6, seed=3)
    for go in ("go nodes 20000", "go depth 5"):
        def lines(extra):
            script = ["setoption name Selective value true", "setoption name Hash value 16", *extra]
            for board in boards:
                script += [f"position fen {board.fen()}", go]
            return [x for x in run_core(core_binary, script) if x.startswith(("info depth", "bestmove"))]

        plain = lines([])
        assert plain == lines(["setoption name Threads value 1"])
        assert plain == lines(["setoption name Threads value 4", "setoption name Threads value 1"])


@pytest.mark.parametrize("kind", ["classic", "int", "kb2"])
def test_four_threads_always_answer_a_legal_move(core_binary, nets, kind):
    net = {"classic": None, "int": nets[0], "kb2": nets[1]}[kind]
    boards = positions(120 if kind == "classic" else 60, seed={"classic": 11, "int": 12, "kb2": 13}[kind])
    moves = answers(core_binary, setup_commands(4, net), boards, "go nodes 2500")
    assert_legal(boards, moves)
    moves = answers(core_binary, setup_commands(4, net), boards[:20], "go depth 4")
    assert_legal(boards[:20], moves)


def test_four_threads_with_the_clock_answer_legal_moves_in_time(core_binary, nets):
    boards = positions(20, seed=21)
    begin = time.monotonic()
    moves = answers(core_binary, setup_commands(4, nets[0], clock=True), boards, "go wtime 400 btime 400 winc 0 binc 0")
    assert_legal(boards, moves)
    # 20 searches, each at most 0.4 * 370 ms = 148 ms hard; generous slack for a loaded machine.
    assert time.monotonic() - begin < 20 * 0.148 + 15
    moves = answers(core_binary, setup_commands(3, None, clock=True), boards[:5], "go movetime 100")
    assert_legal(boards[:5], moves)


def test_a_clock_search_with_threads_stays_within_its_hard_limit(core_binary):
    board = chess.Board("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")
    out = run_core(core_binary, [*setup_commands(4, clock=True), f"position fen {board.fen()}",
                                 "go wtime 2000 btime 2000 winc 0 binc 0"], timeout=60)
    (spent,) = [int(re.search(r" time (\d+)", x)[1]) for x in out if x.startswith("info depth")]
    assert spent < 2000 * 0.4 + 300, spent  # hard limit 0.4 of (2000 - 30), plus the abort granularity


def test_four_threads_find_a_mate_in_one_and_count_every_threads_nodes(core_binary):
    board = chess.Board("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1")
    out = run_core(core_binary, [*setup_commands(4), f"position fen {board.fen()}", "go depth 4"])
    assert "score mate 1" in " ".join(out)
    assert [x for x in out if x.startswith("bestmove")] == ["bestmove d1d8"]
    # The node limit is the main thread's: the sum over four busy threads is not below it.
    board = chess.Board()
    out = run_core(core_binary, [*setup_commands(4), f"position fen {board.fen()}", "go nodes 30000"])
    (nodes,) = [int(re.search(r"nodes (\d+)", x)[1]) for x in out if x.startswith("info depth")]
    assert nodes >= 30000


def test_a_timed_go_without_clock_search_stays_single_threaded_and_deterministic(core_binary):
    board = chess.Board()
    script = ["setoption name Nps value 1000000", "setoption name Threads value 4", f"position fen {board.fen()}",
              "go wtime 3000 btime 3000 winc 0 binc 0 nodes 20000"]
    first = [x for x in run_core(core_binary, script) if x.startswith(("info depth", "bestmove"))]
    second = [x for x in run_core(core_binary, script) if x.startswith(("info depth", "bestmove"))]
    strip = lambda lines: [re.sub(r" time \d+ nps \d+", "", x) for x in lines]  # noqa: E731
    assert strip(first) == strip(second)


@pytest.fixture(scope="module")
def tsan_binary(tmp_path_factory):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip("no C++ compiler")
    binary = tmp_path_factory.mktemp("core-tsan") / "chessbot-core-tsan"
    env = dict(os.environ, CORE_EXTRA_FLAGS="-O1 -g -fsanitize=thread")
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=REPO_ROOT, env=env, capture_output=True,
                           text=True, timeout=900)
    if build.returncode != 0:
        pytest.skip("the compiler cannot build with -fsanitize=thread: " + build.stderr[-300:])
    return binary


def test_no_data_race_under_thread_sanitizer(tsan_binary, nets):
    for net, count, seed in ((None, 16, 31), (nets[0], 12, 32), (nets[1], 12, 33)):
        boards = positions(count, seed)
        moves = answers(tsan_binary, setup_commands(4, net), boards, "go nodes 3000", timeout=1200)
        assert_legal(boards, moves)
    boards = positions(4, seed=34)
    moves = answers(tsan_binary, setup_commands(4, nets[0], clock=True), boards, "go wtime 1500 btime 1500 winc 0 binc 0")
    assert_legal(boards, moves)

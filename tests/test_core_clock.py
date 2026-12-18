"""ClockSearch ("Lichess mode", AGENTS.md): the time limits and the clock-driven search.

The allotment (``limits`` debug command, ``core/timeman.*``) is a pure function and is
tested against an independent restatement of the documented rule. The two integration
tests are the only timing-dependent ones and assert on legality, a generous time bound
and the absence of any change to a fixed-node search.
"""

from __future__ import annotations

import re
import time

import chess
import pytest

from tests.test_core_uci import REPO_ROOT, build_core, run_core  # noqa: F401  (REPO_ROOT re-exported)

MAX_MS = 1_000_000_000


@pytest.fixture(scope="module")
def core_binary(tmp_path_factory):
    binary = tmp_path_factory.mktemp("core-clock") / "chessbot-core"
    build_core(binary)
    return binary


def model_limits(time_ms: int, inc_ms: int, togo: int, overhead: int) -> tuple[int, int]:
    avail = max(0, min(max(time_ms, 0), MAX_MS) - min(max(overhead, 0), 1_000_000))
    if togo <= 0 and min(max(inc_ms, 0), MAX_MS) == 0:  # sudden death: latency reserve, longer horizon
        spend = avail - min(avail // 2, 3000)
        soft = spend // 40
        hard = min(3 * soft, spend // 5)
        return min(soft, hard), hard
    moves = min(max(togo if togo > 0 else 25, 1), 100)
    soft = avail // moves + min(max(inc_ms, 0), MAX_MS) * 3 // 4
    hard = min(5 * soft, avail * 2 // 5)
    return min(soft, hard), hard


def limits(binary, *args) -> tuple[int, int]:
    (line,) = [x for x in run_core(binary, [f"limits {' '.join(map(str, args))}"]) if x.startswith("limits")]
    m = re.fullmatch(r"limits soft_ms (\d+) hard_ms (\d+)", line)
    assert m, line
    return int(m[1]), int(m[2])


CASES = [
    (1000, 0, 0, 30), (60_000, 0, 0, 30), (60_000, 1000, 0, 30), (10_000, 0, 1, 30), (300, 5000, 0, 30),
    (10, 0, 0, 30), (-5, 0, 0, 30), (180_000, 2000, 10, 300), (5000, 3000, 40, 0), (900_000, 0, 0, 30),
    (1500, 100, 0, 30), (2**40, 2**40, 0, 10**9),
]


@pytest.mark.parametrize("time_ms,inc,togo,overhead", CASES)
def test_limits_match_the_documented_rule(core_binary, time_ms, inc, togo, overhead):
    soft, hard = limits(core_binary, "time", time_ms, "inc", inc, "togo", togo, "overhead", overhead)
    assert (soft, hard) == model_limits(time_ms, inc, togo, overhead)
    assert 0 <= soft <= hard
    # Never plan to use more than 40% of what is left once the overhead is paid.
    assert hard <= max(0, time_ms - overhead) * 2 // 5 or time_ms > MAX_MS


def test_limits_shape(core_binary):
    # Rises with the clock and the increment, never past 40% of the clock, so >= 1 s left never flags.
    prev = (0, 0)
    for t in (500, 1000, 2000, 5000, 20_000, 120_000):
        now = limits(core_binary, "time", t, "inc", 0)
        assert now[0] >= prev[0] and now[1] >= prev[1]
        assert now[1] <= t * 2 // 5
        prev = now
    assert limits(core_binary, "time", 20_000, "inc", 1000)[0] > limits(core_binary, "time", 20_000, "inc", 0)[0]
    assert limits(core_binary, "time", 20_000, "togo", 5)[0] > limits(core_binary, "time", 20_000, "togo", 40)[0]
    # Bullet: 1 s on the clock gives a small, safe slice.
    soft, hard = limits(core_binary, "time", 1000, "inc", 0)
    assert hard < 400 and soft < hard
    assert limits(core_binary, "movetime", 500, "overhead", 30) == (470, 470)
    assert limits(core_binary, "movetime", 10, "overhead", 30) == (0, 0)


def test_sudden_death_keeps_a_latency_reserve(core_binary):
    # 3+0 at move ~45 with 19 s left (the game lost on time): spend well under a second per move,
    # and with 2 s left keep at least 1 s back for the moves still to come.
    soft, hard = limits(core_binary, "time", 19_000, "inc", 0, "overhead", 300)
    assert soft <= 400 and hard <= 1200
    soft, hard = limits(core_binary, "time", 2000, "inc", 0, "overhead", 300)
    assert hard <= 200
    # An increment or moves-to-go keeps the ordinary rule.
    assert limits(core_binary, "time", 19_000, "inc", 2000, "overhead", 300)[0] > 1000


def play(binary, commands, timeout=30):
    return run_core(binary, commands, timeout=timeout)


def test_clock_search_returns_a_legal_move_within_the_clock(core_binary):
    fens = [chess.STARTING_FEN, "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
            "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"]
    for fen in fens:
        board = chess.Board(fen)
        begin = time.monotonic()
        out = play(core_binary, ["setoption name ClockSearch value true", "setoption name MoveOverhead value 30",
                                 f"position fen {fen}", "go wtime 1000 btime 1000 winc 0 binc 0"])
        elapsed = time.monotonic() - begin
        (best,) = [x.split()[1] for x in out if x.startswith("bestmove")]
        assert chess.Move.from_uci(best) in board.legal_moves
        (spent,) = [int(re.search(r" time (\d+)", x)[1]) for x in out if x.startswith("info depth")]
        assert spent < 1000, spent  # the search itself, by its own clock: the hard limit is 190 ms
        assert elapsed < 1.5, elapsed  # wall time with slack for process start on a loaded machine
        assert not any("error" in x for x in out)
        assert not any("benchmark" in x for x in out)  # no nps measurement when on


def test_clock_search_movetime_and_tiny_clocks(core_binary):
    fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
    board = chess.Board(fen)
    # (command, the hard limit in seconds it should respect); wall time gets a second of slack.
    for go, hard in (("go movetime 300", 0.3), ("go wtime 50 btime 50", 0.0), ("go wtime 0 btime 0", 0.0),
                     ("go wtime 2000 btime 2000 winc 1000 binc 1000 movestogo 1", 0.8)):
        bound = hard + 1.0
        begin = time.monotonic()
        out = play(core_binary, ["setoption name ClockSearch value true", f"position fen {fen}", go])
        assert time.monotonic() - begin < bound, go
        (best,) = [x.split()[1] for x in out if x.startswith("bestmove")]
        assert chess.Move.from_uci(best) in board.legal_moves


def test_clock_search_keeps_the_depth_and_node_limits(core_binary):
    out = play(core_binary, ["setoption name ClockSearch value true", "position startpos",
                             "go wtime 60000 btime 60000 depth 3"])
    assert any(x.startswith("info depth 3 ") for x in out)
    out = play(core_binary, ["setoption name ClockSearch value true", "position startpos",
                             "go wtime 60000 btime 60000 nodes 4000"])
    (nodes,) = [int(re.search(r"nodes (\d+)", x)[1]) for x in out if x.startswith("info depth")]
    assert 4000 <= nodes < 4200


def test_fixed_node_search_is_unchanged_by_the_option_and_deterministic(core_binary):
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 2 9"
    base = ["setoption name Selective value true", "setoption name Hash value 16", f"position fen {fen}",
            "go nodes 30000", "go depth 5"]
    keep = lambda out: [x for x in out if x.startswith(("info depth", "bestmove"))]
    off = keep(play(core_binary, base))
    assert off == keep(play(core_binary, base))
    on = keep(play(core_binary, ["setoption name ClockSearch value true", *base]))
    assert on == off  # ClockSearch only changes timed searches
    off2 = keep(play(core_binary, ["setoption name ClockSearch value true", "setoption name ClockSearch value false", *base]))
    assert off2 == off

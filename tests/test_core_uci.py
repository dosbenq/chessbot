"""UCI front end and clock layer of the compiled core (stage 5 of the core package).

The time layer is a pure function from clock state to a node budget; the
``budget`` debug command prints it, so it is tested here without any search.
The clock games are the only timing-dependent part. The suite plays a small
number with a generous clock and asserts on legality and on flagging only; the
full 50-game run, with the time-used-against-allotted table, is

    CORE_UCI_CLOCK_GAMES=50 uv run pytest tests/test_core_uci.py -k clock_games
    uv run python tests/test_core_uci.py --games 50 --out results/core-uci-v1
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import chess
import chess.engine
import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
MAX_MS = 1_000_000_000
MAX_NPS = 10_000_000_000


def build_core(output: Path) -> None:
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    build = subprocess.run(
        ["sh", "core/build.sh", str(output)], cwd=REPO_ROOT, capture_output=True, text=True, timeout=180
    )
    assert build.returncode == 0, build.stdout + build.stderr


@pytest.fixture(scope="session")
def core_binary(tmp_path_factory):
    binary = tmp_path_factory.mktemp("core-uci") / "chessbot-core"
    build_core(binary)
    return binary


def run_core(binary: Path, commands: list[str], timeout: float = 60) -> list[str]:
    process = subprocess.run(
        [str(binary)],
        input="\n".join([*commands, "quit", ""]),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    assert process.returncode == 0, process.stderr
    return process.stdout.splitlines()


# ------------------------------------------------------------------ time layer


def model_allotted(time_ms: int, inc_ms: int, togo: int, overhead: int) -> int:
    """An independent restatement of the documented rule (core/docs/uci.md)."""
    usable = max(0, min(max(time_ms, 0), MAX_MS) - min(max(overhead, 0), 1_000_000))
    moves_left = min(max(togo if togo > 0 else 30, 1), 100)
    share = usable // moves_left + min(max(inc_ms, 0), MAX_MS) // 2
    return min(share, usable if moves_left == 1 else usable // 2)


def model_nodes(ms: int, nps: int, percent: int) -> int:
    ms = min(max(ms, 0), MAX_MS)
    nps = min(nps, MAX_NPS)
    return max(1, (ms // 1000 * nps + ms % 1000 * nps // 1000) * percent // 100)


def budgets(binary: Path, cases: list[dict[str, int]]) -> list[tuple[int, int]]:
    """Run each case through the ``budget`` command; returns (allotted_ms, nodes)."""
    commands = [
        "budget "
        + " ".join(f"{key} {value}" for key, value in case.items())
        for case in cases
    ]
    rows = []
    for line in run_core(binary, commands):
        parts = line.split()
        assert parts[:2] == ["budget", "allotted_ms"] and parts[3] == "nodes", line
        rows.append((int(parts[2]), int(parts[4])))
    assert len(rows) == len(cases)
    return rows


def case(time_ms, inc=0, togo=0, nps=1_000_000, overhead=30, percent=80):
    return {"time": time_ms, "inc": inc, "togo": togo, "nps": nps, "overhead": overhead, "percent": percent}


GRID = [
    case(t, inc, togo, nps, overhead, percent)
    for t in (-50, 0, 10, 30, 31, 100, 1_000, 5_000, 60_000, 600_000)
    for inc in (0, 50, 2_000)
    for togo in (0, 1, 2, 10, 40)
    for nps, overhead, percent in ((1_000_000, 30, 80), (50_000, 0, 100), (3_000_000, 200, 50))
]


def test_budget_matches_the_documented_rule(core_binary):
    rows = budgets(core_binary, GRID)
    for c, (allotted, nodes) in zip(GRID, rows, strict=True):
        expected = model_allotted(c["time"], c["inc"], c["togo"], c["overhead"])
        assert allotted == expected, c
        assert nodes == model_nodes(expected, c["nps"], c["percent"]), c


def test_budget_never_exceeds_the_time_left(core_binary):
    rows = budgets(core_binary, GRID)
    for c, (allotted, nodes) in zip(GRID, rows, strict=True):
        left = max(0, c["time"] - c["overhead"])
        assert 0 <= allotted <= left, c
        # At the measured speed, at most what the time left allows.
        assert nodes <= max(1, left * c["nps"] // 1000), c
        # The planned share of the speed is respected.
        assert nodes <= max(1, allotted * c["nps"] * c["percent"] // 100_000 + 1), c


def test_budget_falls_as_the_clock_falls(core_binary):
    times = list(range(0, 20_001, 250)) + [30_000, 60_000, 600_000]
    for inc in (0, 100):
        for togo in (0, 3):
            rows = budgets(core_binary, [case(t, inc, togo) for t in times])
            allotments = [a for a, _ in rows]
            nodes = [n for _, n in rows]
            assert allotments == sorted(allotments), (inc, togo)
            assert nodes == sorted(nodes), (inc, togo)
            assert nodes[0] < nodes[-1]


def test_budget_respects_increment_and_moves_to_go(core_binary):
    base, more_inc, big_inc = budgets(
        core_binary, [case(10_000, 0), case(10_000, 100), case(10_000, 100_000)]
    )
    assert base[0] < more_inc[0] <= big_inc[0]
    # An increment arrives after the move: even a huge one cannot take more than
    # half of what is left, unless this is the last move before the control.
    assert big_inc[0] <= (10_000 - 30) // 2
    # Fewer moves to the next control means a bigger share of the clock each.
    shares = [a for a, _ in budgets(core_binary, [case(60_000, 0, togo) for togo in (50, 20, 10, 5, 2, 1)])]
    assert shares == sorted(shares)
    assert len(set(shares)) == len(shares)
    # With one move to the control it may spend what is left (less the overhead), not more.
    assert shares[-1] == 60_000 - 30
    # The default horizon applies when there is no moves-to-go.
    assert budgets(core_binary, [case(60_000), case(60_000, togo=30)])[0] == budgets(
        core_binary, [case(60_000, togo=30)]
    )[0]


def test_budget_has_a_floor_of_one_node(core_binary):
    rows = budgets(
        core_binary,
        [case(-1_000), case(0), case(30), case(5), case(1_000, nps=0), case(1_000, nps=1), case(2, nps=1, percent=1)],
    )
    assert [nodes for _, nodes in rows] == [1] * 7


def test_budget_survives_extreme_input(core_binary):
    huge = 9_223_372_036_854_775_807
    rows = budgets(
        core_binary,
        [case(huge, huge, huge, 10**18, 10**9, 100), case(-huge, -huge, -huge, 0, -5, 100), case(huge, 0, 1, MAX_NPS)],
    )
    assert rows[0][0] <= MAX_MS
    assert rows[0][1] == model_nodes(model_allotted(huge, huge, 100, 1_000_000), MAX_NPS, 100)
    assert rows[1] == (0, 1)
    assert rows[2][1] == model_nodes(MAX_MS - 30, MAX_NPS, 80)


def test_movetime_budget(core_binary):
    lines = run_core(
        core_binary,
        ["budget movetime 1000 nps 100000", "budget movetime 30 nps 100000", "budget movetime -5 nps 100000",
         "budget movetime 100 nps 100000 overhead 0 percent 100"],
    )
    assert lines == [
        f"budget nodes {model_nodes(970, 100_000, 70)}",
        "budget nodes 1",
        "budget nodes 1",
        "budget nodes 10000",
    ]


def test_timeman_files_do_not_read_a_clock():
    source = (REPO_ROOT / "core" / "timeman.cpp").read_text() + (REPO_ROOT / "core" / "timeman.hpp").read_text()
    for forbidden in ("chrono", "ctime", "time.h", "clock(", "gettimeofday", "<thread>"):
        assert forbidden not in source
    for name in ("search.cpp", "search.hpp", "fast_search.cpp", "fast_search.hpp"):
        text = (REPO_ROOT / "core" / name).read_text()
        for forbidden in ("chrono", "<ctime>", "time.h", "gettimeofday"):
            assert forbidden not in text, name
    # ClockSearch ("Lichess mode"): the only clock the search code can use is the Stopwatch, which lives in its
    # own header, and only the two searches include it.
    includers = sorted(p.name for p in (REPO_ROOT / "core").glob("*.[ch]pp") if "stopwatch.hpp" in p.read_text())
    assert includers == ["fast_search.cpp", "search.cpp"], includers


# ---------------------------------------------------------------- build script


def test_build_ignores_tools_and_rejects_a_second_main(tmp_path):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    core = tmp_path / "core"
    shutil.copytree(REPO_ROOT / "core", core, ignore=shutil.ignore_patterns("chessbot-core", "*.jsonl"))
    (core / "tools").mkdir(exist_ok=True)
    (core / "tools" / "bench.cpp").write_text("int main() { return 7; }\n")
    (core / "extra.cpp").write_text("int unreferenced_helper() { return 1; }\n")  # no main, not used by main.cpp
    out = tmp_path / "engine"
    ok = subprocess.run(["sh", str(core / "build.sh"), str(out)], capture_output=True, text=True, timeout=180)
    assert ok.returncode == 0, ok.stderr
    assert run_core(out, ["isready"]) == ["readyok"]  # the engine, not the tool

    (core / "second.cpp").write_text("int main() { return 1; }\n")
    bad = subprocess.run(["sh", str(core / "build.sh"), str(tmp_path / "never")], capture_output=True, text=True)
    assert bad.returncode != 0
    assert "second.cpp" in bad.stderr and "main" in bad.stderr
    assert not (tmp_path / "never").exists()


# --------------------------------------------------------------------- options


def test_uci_lists_options_python_chess_can_read(core_binary):
    with chess.engine.SimpleEngine.popen_uci(str(core_binary), timeout=30) as engine:
        options = engine.options
        assert {"Nps", "MoveOverhead", "SpeedPercent", "InfiniteNodes"} <= set(options)
        assert options["MoveOverhead"].default == 30 and options["MoveOverhead"].max == 60_000
        assert options["Nps"].default == 0
        engine.configure({"Nps": 123_456, "MoveOverhead": 0})
        engine.ping()


def test_setoption_changes_the_budget_and_bad_ones_change_nothing(core_binary):
    lines = run_core(
        core_binary,
        [
            "budget time 10000 inc 0",  # no speed yet: the floor
            "setoption name Nps value 1000000",
            "budget time 10000 inc 0",
            "setoption name moveoverhead value 0",  # names are case-insensitive
            "budget time 10000 inc 0",
            "setoption name SpeedPercent value 100",
            "budget time 10000 inc 0",
            "setoption name SpeedPercent value 0",  # out of range
            "setoption name SpeedPercent value fast",  # not a number
            "setoption name SpeedPercent",  # no value
            "setoption name No Such Option value 1",
            "setoption",
            "setoption name",
            "budget time 10000 inc 0",  # unchanged by the rejected ones
        ],
    )
    errors = [line for line in lines if line.startswith("info string error")]
    assert len(errors) == 6, lines
    first, second, third, fourth, last = [line for line in lines if line.startswith("budget")]
    assert first.endswith("nodes 1")
    assert second == f"budget allotted_ms {model_allotted(10_000, 0, 0, 30)} nodes {model_nodes(model_allotted(10_000, 0, 0, 30), 1_000_000, 70)}"
    assert third == f"budget allotted_ms {model_allotted(10_000, 0, 0, 0)} nodes {model_nodes(model_allotted(10_000, 0, 0, 0), 1_000_000, 70)}"
    assert fourth == f"budget allotted_ms {model_allotted(10_000, 0, 0, 0)} nodes {model_nodes(model_allotted(10_000, 0, 0, 0), 1_000_000, 100)}"
    assert last == fourth


# ------------------------------------------------------------------ go on a clock


def test_timed_go_measures_speed_once_and_only_for_timed_searches(core_binary):
    lines = run_core(
        core_binary,
        [
            "position startpos",
            "go depth 2",
            "go nodes 3000",
            "go depth 2 nodes 100",
            "ucinewgame",
            "go depth 1",
            "go wtime 1000 btime 1000",
            "go movetime 100",
            "go wtime 1000 btime 1000",
        ],
        timeout=120,
    )
    benchmarks = [i for i, line in enumerate(lines) if line.startswith("info string benchmark")]
    first_timed = next(i for i, line in enumerate(lines) if " time " in line)
    assert len(benchmarks) == 1 and benchmarks[0] < first_timed
    # Nothing before the first timed go measured anything, and the limited searches
    # print exactly the old lines (no time or nps fields).
    for line in lines[: benchmarks[0]]:
        assert " time " not in line and " nps " not in line
    assert sum(line.startswith("bestmove") for line in lines) == 7
    assert all(line.split()[1] != "0000" for line in lines if line.startswith("bestmove"))


def test_nps_option_skips_the_benchmark_and_bounds_the_search(core_binary):
    lines = run_core(
        core_binary,
        [
            "setoption name Nps value 200000",
            "setoption name MoveOverhead value 0",
            "setoption name SpeedPercent value 100",
            "position startpos",
            "go movetime 50",
            "go wtime 600 btime 600",  # 600/30 = 20 ms
            "go movetime 50 nodes 30",  # an explicit node limit still applies
            "go wtime 0 btime 0",
            "go btime 5000",  # not our clock: falls back to a fixed budget
        ],
    )
    assert not any("benchmark" in line for line in lines)
    infos = [line.split() for line in lines if line.startswith("info depth")]
    nodes = [int(info[info.index("nodes") + 1]) for info in infos]
    assert nodes[0] <= 10_000 and nodes[1] <= 4_000 and nodes[2] <= 30 and nodes[3] <= 100  # depth one always completes
    assert nodes[4] <= 2_000_000
    assert all(line != "bestmove 0000" for line in lines)


def test_negative_and_odd_clock_values_still_move(core_binary):
    lines = run_core(
        core_binary,
        [
            "setoption name Nps value 100000",
            "position startpos",
            "go wtime -300 btime -300 winc -5 binc 20 movestogo 0",
            "go wtime 1000 btime 1000 movestogo 1",
            "go wtime 1000 btime 1000 movestogo 99999",
            "go movetime -1",
            "go wtime 5000 btime 5000 winc 100 binc 100 depth 2",
        ],
    )
    best = [line for line in lines if line.startswith("bestmove")]
    assert len(best) == 5 and "bestmove 0000" not in best
    depths = [int(line.split()[2]) for line in lines if line.startswith("info depth")]
    assert depths[-1] <= 2


def test_clock_on_the_wrong_side_is_not_ours(core_binary):
    # Black to move: only btime counts. Two searches of very different size.
    lines = run_core(
        core_binary,
        [
            "setoption name Nps value 100000",
            "setoption name MoveOverhead value 0",
            "position startpos moves e2e4",
            "go wtime 100000 btime 100",
            "go wtime 100 btime 100000",
        ],
    )
    nodes = [int(line.split()[line.split().index("nodes") + 1]) for line in lines if line.startswith("info depth")]
    assert nodes[0] < nodes[1]


# -------------------------------------------------------------- infinite and stop


def test_go_infinite_waits_for_stop_and_stop_alone_is_harmless(core_binary):
    lines = run_core(
        core_binary,
        [
            "setoption name InfiniteNodes value 5000",
            "stop",  # nothing running
            "position startpos",
            "go infinite",
            "isready",
            "stop",
            "stop",  # the move is released once
            "go",  # a bare go is answered at once, with the fixed budget
            "ponderhit",
            "stop",
            "go infinite",
            "ucinewgame",  # starting something new discards the unannounced move
            "stop",
            "go infinite",
            "position startpos moves e2e4",
            "stop",
            "isready",
        ],
    )
    # The info line comes at once, the move only on `stop`.
    assert lines[0].startswith("info depth") and lines[1] == "readyok"
    assert lines[2].startswith("bestmove ") and lines[2] != "bestmove 0000"
    assert lines[3].startswith("info depth") and lines[4].startswith("bestmove ")
    assert lines[5].startswith("info depth")  # the third go infinite
    assert lines[6].startswith("info depth")  # the fourth
    assert lines[7:] == ["readyok"]
    nodes = [int(line.split()[line.split().index("nodes") + 1]) for line in lines if line.startswith("info depth")]
    assert all(n <= 5000 for n in nodes)


def test_go_infinite_through_python_chess(core_binary):
    with chess.engine.SimpleEngine.popen_uci(str(core_binary), timeout=60) as engine:
        engine.configure({"InfiniteNodes": 20_000})
        board = chess.Board()
        with engine.analysis(board) as analysis:  # sends go infinite, then stop
            analysis.stop()
            result = analysis.wait()
        assert result.move in board.legal_moves


# -------------------------------------------------------------- malformed input


def test_unknown_commands_and_garbage_are_ignored(core_binary):
    lines = run_core(
        core_binary,
        [
            "",
            "   ",
            "xyzzy",
            "debug on",
            "register later",
            "ponderhit",
            "UCI",
            "isready extra tokens",
            "position",
            "position fen",
            "position startpos extra",
            "position startpos moves e2e4 xx",
            "go depth 1",
            "setoption value 3",
            "go depth",
            "go depth -1",
            "go wtime",
            "go wtime abc",
            "go nodes 18446744073709551616",
            "perft",
            "perft 11",
            "perft 2",  # no position yet: still rejected after errors above
            "position startpos",
            "go depth 1 foo bar",
            "go depth 1 wtime banana",
            "isready",
        ],
    )
    assert "uciok" not in lines  # `UCI` in capitals is not `uci`
    assert lines.count("readyok") == 2
    # Each rejected `go` answers bestmove 0000, never a real move on a stale position.
    errors = [i for i, line in enumerate(lines) if line.startswith("info string error")]
    assert errors
    assert lines.count("bestmove 0000") == 7
    go_with_position = [line for line in lines if line.startswith("bestmove") and line != "bestmove 0000"]
    assert len(go_with_position) == 1  # `go depth 1 foo bar`: unknown words are ignored


def test_rejected_position_then_clock_go_does_not_play(core_binary):
    lines = run_core(
        core_binary,
        [
            "setoption name Nps value 100000",
            "position startpos moves e2e4 e7e5",
            "position startpos moves e2e5",
            "go wtime 1000 btime 1000",
            "go infinite",
            "stop",
            "position startpos",
            "go wtime 1000 btime 1000",
        ],
    )
    assert lines.count("bestmove 0000") == 2
    assert lines[-1].startswith("bestmove ") and lines[-1] != "bestmove 0000"
    assert not any(line.startswith("info depth") for line in lines[: lines.index("bestmove 0000") + 1])


def test_ucinewgame_clears_the_position_and_pending_move(core_binary):
    lines = run_core(
        core_binary,
        [
            "position startpos moves e2e4 e7e5 g1f3",
            "ucinewgame",
            "legal",
            "position fen bad",
            "ucinewgame",
            "legal",
        ],
    )
    start = chess.Board()
    expected = "legal " + " ".join(m.uci() for m in start.legal_moves)
    assert [line for line in lines if line.startswith("legal")] == [expected, expected]


def test_very_long_lines_do_not_break_the_loop(core_binary):
    lines = run_core(core_binary, ["go " + "foo " * 50_000 + "depth 1", "x" * 200_000, "isready"])
    assert lines[-1] == "readyok"
    assert lines[-2].startswith("bestmove ")


# ------------------------------------------------------------------- clock games

OPENINGS = [
    "", "e2e4 e7e5", "d2d4 d7d5", "c2c4 e7e5", "g1f3 d7d5", "e2e4 c7c5", "d2d4 g8f6", "e2e4 e7e6",
    "c2c4 c7c5", "e2e4 c7c6",
]
OVERHEAD_MS = 30  # the engine's default MoveOverhead


def allotted_for(clock_ms: float, inc_ms: float) -> int:
    return model_allotted(int(clock_ms), int(inc_ms), 0, OVERHEAD_MS)


def play_clock_game(
    binary: Path, index: int, base_s: float, inc_s: float, max_plies: int, options: dict | None = None
) -> dict:
    """Two engine processes play each other, each side on a real clock.

    The harness is the GUI: it sends the clocks, times every move by the wall
    clock and flags a side whose clock goes below zero before its increment.
    """
    board = chess.Board()
    for uci in OPENINGS[index % len(OPENINGS)].split():
        board.push_uci(uci)
    clocks = {chess.WHITE: base_s * 1000, chess.BLACK: base_s * 1000}
    inc = inc_s * 1000
    moves, flagged, illegal, error = [], None, None, None
    lowest = base_s * 1000  # lowest clock seen after a move, before the increment
    with (
        chess.engine.SimpleEngine.popen_uci(str(binary), timeout=60) as white,
        chess.engine.SimpleEngine.popen_uci(str(binary), timeout=60) as black,
    ):
        engines = {chess.WHITE: white, chess.BLACK: black}
        for engine in engines.values():
            if options:
                engine.configure(options)
        while not board.is_game_over(claim_draw=True) and board.ply() < max_plies and not (flagged or illegal or error):
            side = board.turn
            limit = chess.engine.Limit(
                white_clock=max(clocks[chess.WHITE], 0) / 1000,
                black_clock=max(clocks[chess.BLACK], 0) / 1000,
                white_inc=inc / 1000,
                black_inc=inc / 1000,
            )
            allotted = allotted_for(clocks[side], inc)
            started = time.perf_counter()
            try:
                result = engines[side].play(board, limit)
            except Exception as exc:  # engine crash or protocol error
                error = f"{type(exc).__name__}: {exc}"
                break
            used = (time.perf_counter() - started) * 1000
            clocks[side] -= used
            lowest = min(lowest, clocks[side])
            if result.move is None or result.move not in board.legal_moves:
                illegal = str(result.move)
                break
            if clocks[side] < 0:
                flagged = "white" if side == chess.WHITE else "black"
            clocks[side] += inc
            moves.append({"used_ms": used, "allotted_ms": allotted, "clock_before_ms": clocks[side] - inc + used})
            board.push(result.move)
        outcome = board.outcome(claim_draw=True)
    return {
        "game": index,
        "opening": OPENINGS[index % len(OPENINGS)],
        "plies": board.ply(),
        "result": outcome.result() if outcome else "*",
        "flagged": flagged,
        "illegal": illegal,
        "error": error,
        "lowest_clock_ms": round(lowest, 1),
        "moves": moves,
    }


def play_many(
    binary: Path, games: int, base_s: float, inc_s: float, max_plies: int, workers: int, options: dict | None = None
) -> list[dict]:
    with ThreadPoolExecutor(workers) as pool:
        futures = [pool.submit(play_clock_game, binary, i, base_s, inc_s, max_plies, options) for i in range(games)]
        return [f.result() for f in futures]


def summarize(results: list[dict], base_s: float, inc_s: float, load: tuple[float, float, float] | None) -> dict:
    moves = [m for r in results for m in r["moves"]]
    used = sorted(m["used_ms"] for m in moves)
    allotted = [m["allotted_ms"] for m in moves]
    ratios = sorted(m["used_ms"] / m["allotted_ms"] for m in moves if m["allotted_ms"] >= 20)
    over = [m["used_ms"] - m["allotted_ms"] for m in moves]
    pct = lambda xs, p: xs[min(len(xs) - 1, int(p * len(xs)))]  # noqa: E731
    return {
        "games": len(results),
        "clock": f"{base_s:g} s + {inc_s:g} s per move, each side",
        "moves": len(moves),
        "plies_per_game_mean": round(statistics.mean(r["plies"] for r in results), 1),
        "losses_on_time": sum(r["flagged"] is not None for r in results),
        "illegal_moves": sum(r["illegal"] is not None for r in results),
        "engine_errors": sum(r["error"] is not None for r in results),
        "results": {k: sum(r["result"] == k for r in results) for k in ("1-0", "0-1", "1/2-1/2", "*")},
        "used_ms_mean": round(statistics.mean(used), 1),
        "used_ms_median": round(pct(used, 0.5), 1),
        "used_ms_p95": round(pct(used, 0.95), 1),
        "used_ms_max": round(used[-1], 1),
        "allotted_ms_mean": round(statistics.mean(allotted), 1),
        "used_over_allotted_median": round(pct(ratios, 0.5), 3),
        "used_over_allotted_p95": round(pct(ratios, 0.95), 3),
        "used_over_allotted_max": round(ratios[-1], 3),
        "lowest_clock_ms_any_game": min(r["lowest_clock_ms"] for r in results),
        "moves_over_allotted": sum(o > 0 for o in over),
        "moves_over_allotted_by_more_than_overhead": sum(o > OVERHEAD_MS for o in over),
        "worst_overrun_ms": round(max(over), 1),
        "load_average_start_end": load,
        "note": "allotted_ms is the engine's own allotment (before its 30 ms overhead is added back); "
        "used_ms is wall time from the harness sending go to receiving bestmove",
    }


def assert_clean(results: list[dict]) -> None:
    for r in results:
        assert r["error"] is None, r
        assert r["illegal"] is None, r
        assert r["flagged"] is None, r
        assert r["moves"], r


def test_clock_games_short(core_binary):
    """Two short games through the whole clock path; legality and flagging only.

    The speed is fixed with `Nps` (no benchmark, no adaptation), so each move
    searches at most a few thousand nodes whatever the load: a flag here would
    mean a broken budget, not a slow machine. Real-load timing is in the full run.
    """
    results = play_many(
        core_binary, games=2, base_s=20.0, inc_s=0.05, max_plies=30, workers=2, options={"Nps": 20_000}
    )
    assert_clean(results)
    assert all(r["plies"] >= 24 for r in results)


@pytest.mark.skipif(
    not os.environ.get("CORE_UCI_CLOCK_GAMES"), reason="set CORE_UCI_CLOCK_GAMES=N for the full clock-game run"
)
def test_clock_games_full(core_binary):
    games = int(os.environ["CORE_UCI_CLOCK_GAMES"])
    results = play_many(core_binary, games, base_s=5.0, inc_s=0.1, max_plies=240, workers=3)
    assert_clean(results)


# ------------------------------------------------------------------ results script


def main() -> int:
    parser = argparse.ArgumentParser(description="Play self-play games on a real clock and write the summary.")
    parser.add_argument("--games", type=int, default=50)
    parser.add_argument("--base", type=float, default=5.0, help="seconds on each clock at the start")
    parser.add_argument("--inc", type=float, default=0.1, help="increment per move, seconds")
    parser.add_argument("--max-plies", type=int, default=240)
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--out", type=Path, default=REPO_ROOT / "results" / "core-uci-v1")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / "chessbot-core"
        build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=REPO_ROOT, capture_output=True, text=True)
        if build.returncode:
            print(build.stdout + build.stderr, file=sys.stderr)
            return 2
        load_start = os.getloadavg()
        results = play_many(binary, args.games, args.base, args.inc, args.max_plies, args.workers)
        load_end = os.getloadavg()
    summary = summarize(results, args.base, args.inc, (round(load_start[0], 1), round(load_end[0], 1), 0))
    summary["load_average_start_end"] = [round(load_start[0], 1), round(load_end[0], 1)]
    summary["workers"] = args.workers
    (args.out / "clock-games.json").write_text(json.dumps(summary, indent=2) + "\n")
    games_lines = [
        json.dumps({k: v for k, v in r.items() if k != "moves"} | {"moves": len(r["moves"])}) for r in results
    ]
    (args.out / "clock-games.jsonl").write_text("\n".join(games_lines) + "\n")
    print(json.dumps(summary, indent=2))
    return 0 if not (summary["losses_on_time"] or summary["illegal_moves"] or summary["engine_errors"]) else 1


if __name__ == "__main__":
    sys.exit(main())

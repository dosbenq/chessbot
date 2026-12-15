"""Deeper selective search in the compiled core: options ``LmrLog``, ``NullDynamic``, ``Hash`` and ``QsTt``,
through core/tools/qs_check.cpp and the UCI binary. Tests skip when no C++ compiler is present.

* Off is the search of ``main``: the frozen digests of tests/test_core_pvs.py cover every default option set;
  here, the options that need another one (``LmrLog`` or ``NullDynamic`` without ``Selective``, ``QsTt`` without
  ``Hash``) change nothing at all.
* UCI: the options are listed off (``Hash`` 0), accept their range and refuse anything else.
* Determinism with the options on, in one process and across processes, and between searches of one UCI
  process (the fixed table is emptied at every ``go``).
* The fixed table is never wiped: a 1 MB table searched far past its size ends full (measurement build).
* Mates are still found and every move is legal."""

from __future__ import annotations

import json
import os
import shutil
import subprocess

import chess
import pytest

from scripts import run_core_search_stage as stage
from scripts.run_core_search_stage import build_tool

MATE = 30_000
BASELINE = "selective,see,rfp,futility,checkext"
DEEP = BASELINE + ",lmrlog,nulldyn,hash,pvs,seeorder"
DEEP_QS = DEEP + ",qstt"
MATE_POSITIONS = stage.REPO_ROOT / "results" / "core-search" / "stage-2" / "mate-positions.json"
UCI_DEEP = ["Selective", "QsSee", "Rfp", "Futility", "CheckExt", "LmrLog", "NullDynamic", "Pvs", "SeeOrder"]


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("deep") / "qs-check")


@pytest.fixture(scope="session")
def stats_tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("deep-stats") / "qs-stats", "-DCORE_ORDER_STATS")


@pytest.fixture(scope="session")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("deep-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def _rows(binary, lines, mode="--batch"):
    return [line.split() for line in stage.run_tool(binary, [mode], lines)]


def lines_for(options: str, fens, depth: int = 0, nodes: int = 0) -> list[str]:
    return [f"{options}\t{depth}\t{nodes}\t{fen}\t" for fen in fens]


def _talk(binary, *commands):
    done = subprocess.run([str(binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                          text=True, timeout=300)
    assert done.returncode == 0, done.stderr
    return done.stdout.splitlines()


# ------------------------------------------------------------------------------------ off
@pytest.mark.parametrize("off, inert", [
    ("-", "lmrlog,nulldyn,qstt"),
    ("see,rfp,futility,checkext", "see,rfp,futility,checkext,lmrlog,nulldyn,qstt"),
    (BASELINE, BASELINE + ",qstt"),
])
def test_options_that_need_another_change_nothing(tool, off, inert):
    fens = stage._playout_fens(9101, 30)
    lines = lines_for(off, fens, depth=4) + lines_for(off, fens, nodes=4000)
    assert _rows(tool, lines) == _rows(tool, [line.replace(off, inert, 1) for line in lines])


# ------------------------------------------------------------------------------------ UCI
def test_uci_options_are_listed_off(uci_binary):
    out = _talk(uci_binary, "uci")
    for line in ("option name LmrLog type check default false",
                 "option name NullDynamic type check default false",
                 "option name Hash type spin default 0 min 0 max 4096",
                 "option name QsTt type check default false"):
        assert line in out


@pytest.mark.parametrize("command", [
    "setoption name Hash value 4097", "setoption name Hash value -1", "setoption name Hash value big",
    "setoption name LmrLog value yes", "setoption name NullDynamic value 1", "setoption name QsTt value",
])
def test_uci_options_refuse_bad_values(uci_binary, command):
    out = _talk(uci_binary, command)
    assert any(line.startswith("info string error") for line in out), out


def test_uci_options_change_the_search_and_false_is_the_default(uci_binary):
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"
    go = [f"position fen {fen}", "go depth 7"]
    base = [f"setoption name {name} value true" for name in ("Selective", "QsSee")]
    default = _talk(uci_binary, *base, *go)
    explicit = _talk(uci_binary, *base, "setoption name LmrLog value false", "setoption name NullDynamic value false",
                     "setoption name Hash value 0", "setoption name QsTt value false", *go)
    assert default == explicit
    for extra in (["setoption name LmrLog value true"], ["setoption name NullDynamic value true"],
                  ["setoption name Hash value 16"]):
        on = _talk(uci_binary, *base, *extra, *go)
        assert on != default, extra
        assert chess.Move.from_uci(on[-1].split()[1]) in chess.Board(fen).legal_moves


# ---------------------------------------------------------------------------- determinism
@pytest.mark.parametrize("options", [DEEP, DEEP_QS, DEEP.replace(",hash", ",hash1") + ",qstt"])
def test_deterministic_and_legal(tool, options):
    fens = stage._playout_fens(9102, 16)
    lines = lines_for(options, fens, depth=6) + lines_for(options, fens, nodes=20000)
    first = _rows(tool, lines)
    assert first == _rows(tool, lines)
    # The same searches in another order (the table is per search, nothing carries over).
    assert first[::-1] == _rows(tool, lines[::-1])
    for fen, row in zip(fens + fens, first):
        assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_uci_searches_do_not_carry_over(uci_binary):
    """One UCI process, the same search before and after other searches: the same output line for line."""
    options = [f"setoption name {name} value true" for name in UCI_DEEP]
    options += ["setoption name Hash value 8", "setoption name QsTt value true"]
    fens = stage._playout_fens(9103, 3)
    searches = [line for fen in fens for line in (f"position fen {fen}", "go nodes 30000")]
    out = [line for line in _talk(uci_binary, *options, *searches, *searches) if not line.startswith("option")]
    half = [line for line in out if line.startswith(("info depth", "bestmove"))]
    assert len(half) == 12 and half[:6] == half[6:]
    fresh = [line for line in _talk(uci_binary, *options, *searches[-2:]) if line.startswith(("info depth", "bestmove"))]
    assert fresh == half[4:6]


# ---------------------------------------------------------------------------- fixed table
def test_the_fixed_table_is_never_wiped(stats_tool):
    """A 1 MB table (65,536 entries). A longer search with the same limits repeats a shorter one node for
    node and then goes on, so the entries in use can only grow with the budget when nothing is ever cleared;
    with the capture search probing too, the table ends full, and positions are found in it."""
    fens = stage._playout_fens(9104, 3)
    for options in (BASELINE + ",lmrlog,nulldyn,hash1", BASELINE + ",lmrlog,nulldyn,hash1,qstt"):
        for fen in fens:
            filled_before = 0
            for nodes in (50_000, 100_000, 200_000, 400_000):
                (row,) = _rows(stats_tool, lines_for(options, [fen], nodes=nodes), mode="--ttstats")
                probes, hits, filled, capacity = map(int, row[4:8])
                assert capacity == 65_536
                assert hits > 0
                assert filled >= filled_before, (options, fen, nodes)
                filled_before = filled
            if options.endswith("qstt"):
                assert probes > 3 * capacity
                assert filled >= 0.99 * capacity, row


def test_the_reference_table_reports_no_fixed_table(stats_tool):
    fens = stage._playout_fens(9105, 2)
    for row in _rows(stats_tool, lines_for(BASELINE, fens, nodes=5000), mode="--ttstats"):
        assert row[6:8] == ["0", "0"]


# ------------------------------------------------------------------------------------ mates
@pytest.mark.parametrize("options", [DEEP, DEEP_QS])
def test_mates_in_two_are_found(tool, options):
    mates = json.loads(MATE_POSITIONS.read_text())["mate_in_two"][:100]
    rows = _rows(tool, lines_for(options, [m["fen"] for m in mates], depth=6))
    assert len(rows) == 100
    for mate, row in zip(mates, rows):
        assert int(row[1]) > MATE - 128, (mate["fen"], row)


def test_a_mated_and_a_stalemated_root_are_reported_as_before(tool):
    stalemated = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"
    checkmated = "R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1"
    for fen in (stalemated, checkmated):
        (row,) = _rows(tool, lines_for(DEEP_QS, [fen], depth=3))
        assert row[0] == "0000"
        assert int(row[1]) == (0 if fen == stalemated else -MATE)

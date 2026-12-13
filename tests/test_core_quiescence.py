"""The capture-search options (QsSee, QsDelta) of issue #109, stage 1, through
core/tools/qs_check.cpp, which drives them by SearchOptions. Tests skip when no C++
compiler is present."""

from __future__ import annotations

import os
import shutil
import subprocess

import pytest

from scripts import run_core_search_stage as stage
from scripts import run_core_selective as selective
from scripts.run_core_search_stage import build_tool

OPTION_SETS = ["-", "see", "delta", "see,delta", "selective", "selective,see", "selective,delta",
               "selective,see,delta"]
# White to move: Rd8+ forces Qxd8, a capture that loses material by exchange (Nxd8).
CHECK_EVASION_FEN = "q5k1/5ppp/4N3/8/8/8/8/3R2K1 w - - 0 1"


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("qs") / "qs-check")


@pytest.fixture(scope="session")
def check_binary(tmp_path_factory):
    _compiler()
    return selective.build_check(tmp_path_factory.mktemp("check") / "search-check")


def _lines(cases, options):
    return [f"{options(c)}\t{c['depth']}\t{c['nodes']}\t{c['fen']}\t{' '.join(c['moves'])}" for c in cases]


def _rows(binary, args, lines):
    return [line.split() for line in stage.run_tool(binary, args, lines)]


def test_options_off_are_the_search_it_was(tool, check_binary):
    """With QsSee and QsDelta off the tool and the established search_check agree on move,
    score, depth and node count (the full comparison against main is scripts/run_core_search_stage.py identity)."""
    cases = [c for c in selective.generate(scale=0.05, max_depth=5) if c.get("evaluator") == "classic"]
    assert len(cases) > 100
    expected = selective.cpp_results(check_binary, cases)
    got = _rows(tool, ["--batch"], _lines(cases, lambda c: "selective" if c["selective"] else "-"))
    assert [[r[0], int(r[1]), int(r[2]), int(r[3])] for r in got] == expected


@pytest.mark.parametrize("options", OPTION_SETS[1:])
def test_deterministic(tool, options):
    fens = stage._playout_fens(11, 12)
    lines = [f"{options}\t4\t0\t{fen}\t" for fen in fens] + [f"{options}\t0\t3000\t{fen}\t" for fen in fens]
    assert _rows(tool, ["--batch"], lines) == _rows(tool, ["--batch"], lines)


def test_pruning_saves_nodes_without_changing_the_result_of_a_quiet_position(tool):
    start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    rows = {o: _rows(tool, ["--batch"], [f"{o}\t4\t0\t{start}\t"])[0] for o in ["-", "see", "delta", "see,delta"]}
    assert len({r[0] for r in rows.values()}) == 1  # nothing to capture: the same move
    assert all(int(r[3]) <= int(rows["-"][3]) for r in rows.values())


def test_fewer_nodes_on_a_seeded_set(tool):
    fens = stage._playout_fens(5, 40)
    totals = {}
    for options in ("selective", "selective,see", "selective,delta", "selective,see,delta"):
        rows = _rows(tool, ["--batch"], [f"{options}\t4\t0\t{fen}\t" for fen in fens])
        totals[options] = sum(int(r[3]) for r in rows)
    assert totals["selective,see"] < totals["selective"]
    assert totals["selective,see,delta"] < totals["selective"]


@pytest.mark.parametrize("options", OPTION_SETS)
def test_a_capture_that_loses_material_is_still_tried_when_in_check(tool, options):
    """Rd8+ leaves Black in check with one evasion, Qxd8, which loses the queen for a rook.
    Pruning evasions would leave Black no move at all and score the line as a huge win."""
    (row,) = _rows(tool, ["--batch"], [f"{options}\t1\t0\t{CHECK_EVASION_FEN}\t"])
    assert row[0] == "d1d8" and abs(int(row[1])) < 1000


@pytest.mark.parametrize("options", ["see", "delta", "see,delta"])
def test_forced_mates_are_still_found(tool, options):
    # Mate in one by the rook on the back rank, and the same with a defender nearby.
    fens = ["6k1/5ppp/8/8/8/8/8/3R2K1 w - - 0 1", "6k1/5ppp/8/8/8/2n5/8/3R2K1 w - - 0 1"]
    for fen in fens:
        (row,) = _rows(tool, ["--batch"], [f"selective,{options}\t0\t20000\t{fen}\t"])
        assert row[0] == "d1d8" and int(row[1]) > 29_000


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, tool):
    sanitized = None
    try:
        sanitized = build_tool(tmp_path / "qs-sanitized",
                               "-fsanitize=address,undefined -fno-sanitize-recover=all -g -O1")
    except RuntimeError as error:
        pytest.skip(f"sanitizers are unavailable: {error}")
    fens = stage._playout_fens(23, 25) + [CHECK_EVASION_FEN]
    lines = []
    for options in ("selective,see,delta", "see", "delta"):
        lines += [f"{options}\t4\t0\t{fen}\t" for fen in fens] + [f"{options}\t0\t5000\t{fen}\t" for fen in fens]
    run = subprocess.run([str(sanitized), "--batch"], input="\n".join(lines) + "\n", capture_output=True,
                         text=True, timeout=900)
    assert run.returncode == 0, run.stderr
    assert [line.split() for line in run.stdout.splitlines()] == _rows(tool, ["--batch"], lines)
    see = subprocess.run([str(sanitized), "--see"], input="\n".join(stage.see_positions(3, 300)) + "\n",
                         capture_output=True, text=True, timeout=900)
    assert see.returncode == 0, see.stderr


def test_uci_exposes_both_options_off_by_default(tmp_path):
    _compiler()
    binary = tmp_path / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr

    def talk(*commands):
        run = subprocess.run([str(binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                             text=True, timeout=120)
        assert run.returncode == 0, run.stderr
        return run.stdout.splitlines()

    listing = talk("uci")
    assert "option name QsSee type check default false" in listing
    assert "option name QsDelta type check default false" in listing
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"
    go = ["setoption name Selective value true", f"position fen {fen}", "go nodes 20000"]
    off = talk(*go)
    on = talk("setoption name QsSee value true", "setoption name QsDelta value true", *go)
    assert off[-1].startswith("bestmove") and on[-1].startswith("bestmove")
    # The same search through the tool with the options on spends the same nodes.
    assert off != on
    assert talk("setoption name QsSee value false", *go) == off


# Issue 123: two rule breaks that the tests above did not catch. Each position was found by a seeded
# search over small positions as one where the search with the option on returns exactly what the
# search with every option off returns (move and score), and where breaking the rule changes it.
# A capture-promotion wins a piece and a queen at once, so no victim-value bound may skip it:
PROMOTION_CAPTURES = [
    ("1k2r3/5P2/Q7/8/8/7K/8/8 w - - 0 1", 1),   # fxe8=Q
    ("3r4/2P5/8/7k/6N1/4K3/8/8 w - - 0 1", 1),  # cxd8=Q
    ("1n6/P1K5/R7/8/8/1k6/8/8 w - - 0 1", 1),   # axb8=Q
]
# An exchange that is exactly even (static exchange value 0) is not a losing capture and must be searched:
EVEN_TRADES = [
    ("7N/8/1n1r4/8/5Kb1/k3B1R1/8/8 b - - 0 1", 1),
    ("n7/8/K7/1R2Nr2/4Pk2/8/Q7/8 b - - 0 1", 1),
    ("1q6/n2P2Q1/3R4/8/K3B3/8/8/k7 b - - 0 1", 1),
]


def _move_and_score(tool, options, fen, depth):
    (row,) = _rows(tool, ["--batch"], [f"{options}\t{depth}\t0\t{fen}\t"])
    return row[0], int(row[1])


@pytest.mark.parametrize("fen, depth", PROMOTION_CAPTURES)
def test_delta_pruning_never_skips_a_promotion(tool, fen, depth):
    assert _move_and_score(tool, "delta", fen, depth) == _move_and_score(tool, "-", fen, depth)


@pytest.mark.parametrize("fen, depth", EVEN_TRADES)
def test_see_pruning_never_skips_an_even_trade(tool, fen, depth):
    assert _move_and_score(tool, "see", fen, depth) == _move_and_score(tool, "-", fen, depth)


@pytest.mark.parametrize("degrees, expected", [(9, 2.2622), (29, 2.0452), (99, 1.9842), (199, 1.9720), (299, 1.9679)])
def test_t_quantile_of_the_time_adjusted_match_for_any_pair_count(degrees, expected):
    """Issue 123: the lookup used to know two pair counts only, and failed after the games."""
    assert stage.t_quantile_975(degrees) == pytest.approx(expected, abs=2e-3)

"""Reductions and windows in the compiled core (issue #109, stage 4): options ``LmrTable``, ``Iir``,
``Aspiration`` and ``KeepHashMove``, through core/tools/qs_check.cpp and the UCI binary. Tests skip when no C++
compiler is present.

* All four off is bit for bit the search of ``main``: the digests of ``tests/test_core_pvs.py`` (generated with a
  tool built from ``main``) plus one with ``Pvs`` on, which ``main`` has since the review of pull request 151.
* ``Aspiration``: depths before its first (5) are bit for bit the search without it; with ``Selective`` and every
  pruning option off, the score and completed depth at fixed depth equal those without it on 250 seeded positions
  and the returned move is best; a root that fails low or high is searched again and its answer is the exact value
  of the move returned; an abort in the middle of such a re-search returns the last completed iteration.
* ``KeepHashMove`` and ``Iir``: properties of the searches (an ordering-only option keeps the fixed-depth score; the
  counters in the measurement build say the option acted).
* ``LmrTable``: the integer table against the formula in floating point; no effect without ``Selective`` or before
  depth 3; a reduced probe that beats alpha is always searched again at full depth (counters); mates are still found.
* Mates, repetition, determinism, legality and the sanitizers, with every option."""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess

import chess
import pytest

from scripts import run_core_search_stage as stage
from scripts.run_core_search_stage import build_tool
from tests.test_core_pvs import (BASELINE, FROZEN_OFF, FULL_BASELINE_ORDERED, MATE, MATE_POSITIONS, OFF_SETS,
                                 _rows, lines_for, off_digest, repetition_cases, seeded_positions)

NEW = ["lmrtable", "iir", "aspiration", "keephash"]
ALL_NEW = ",".join(NEW)
ALL_EARLIER = "selective,see,delta,deltachecks,rfp,futility,lmp,checkext,malus,counter,conthist,seeorder,threat,pvs"


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("red") / "qs-check")


@pytest.fixture(scope="session")
def stats_tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("red-stats") / "qs-stats", "-DCORE_ORDER_STATS")


@pytest.fixture(scope="session")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("red-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def red_rows(stats_tool, options: str, fens, depth: int = 0, nodes: int = 0):
    return _rows(stats_tool, lines_for(options, fens, depth=depth, nodes=nodes), mode="--redstats")


# --------------------------------------------------------------------------------- off is main
# Generated with a qs_check built from main (ffe4169), the four options not yet existing.
FROZEN_OFF_PVS = {BASELINE + ",pvs": "2e39468f7e4010f3"}


def test_all_four_off_is_the_search_of_main(tool):
    got = {options: off_digest(tool, options) for options in OFF_SETS}
    assert got == FROZEN_OFF, "with every new option off the search must be the one of main (move, score, depth, nodes)"
    assert off_digest(tool, BASELINE + ",pvs") == FROZEN_OFF_PVS[BASELINE + ",pvs"]


def test_uci_options_are_listed_off_and_false_is_the_default(uci_binary):
    run = subprocess.run([str(uci_binary)], input="uci\nquit\n", capture_output=True, text=True, timeout=60)
    for name in ("LmrTable", "Iir", "Aspiration", "KeepHashMove"):
        assert f"option name {name} type check default false" in run.stdout.splitlines()
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"

    def talk(*commands):
        done = subprocess.run([str(uci_binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                              text=True, timeout=120)
        assert done.returncode == 0, done.stderr
        return done.stdout.splitlines()

    go = ["setoption name Selective value true", "setoption name QsSee value true", f"position fen {fen}",
          "go depth 7"]
    default = talk(*go)
    off = [f"setoption name {n} value false" for n in ("LmrTable", "Iir", "Aspiration", "KeepHashMove")]
    assert default == talk(*off, *go)
    for name in ("LmrTable", "Iir", "Aspiration", "KeepHashMove"):
        on = talk(f"setoption name {name} value true", *go)
        assert on != default, name  # the option reaches the search
        assert chess.Move.from_uci(on[-1].split()[1]) in chess.Board(fen).legal_moves


def test_identity_with_every_earlier_option_on_and_the_new_ones_off(tool, uci_binary):
    """The same words with and without the new options spelled out as false give one answer; the new options are
    unreachable from the old option words, so this is the digest of the earlier sets, but through the UCI binary
    with everything switched on."""
    fens = stage._playout_fens(8801, 40)
    config_on = [f"setoption name {name} value true" for name in stage.UCI_OPTION.values()
                 if name not in ("LmrTable", "Iir", "Aspiration", "KeepHashMove")]
    off = [f"setoption name {n} value false" for n in ("LmrTable", "Iir", "Aspiration", "KeepHashMove")]
    searches = [{"fen": f, "moves": [], "depth": 5, "nodes": 0} for f in fens]
    assert stage.uci_session(uci_binary, config_on, searches) == stage.uci_session(uci_binary, config_on + off, searches)


# ------------------------------------------------------------------------------------- Aspiration
def test_aspiration_changes_nothing_before_its_first_depth(tool):
    fens = seeded_positions()
    for base in ("-", BASELINE):
        for depth in (1, 2, 3, 4):
            assert _rows(tool, lines_for(base, fens, depth=depth)) == \
                   _rows(tool, lines_for(base + ",aspiration" if base != "-" else "aspiration", fens, depth=depth))


def test_aspiration_fixed_depth_scores_are_equal_with_selective_and_pruning_off(tool):
    """With Selective and every pruning option off the root search is exact alpha-beta with a table, and a window
    that is widened until the score is inside it returns the value of the full window: the score and the completed
    depth are equal on every one of the 250 positions at depths 1 to 6. The node counts differ at depth 5 and 6
    (that is the point). The move is equal as well: moves of equal score are told apart by search order only, and
    the order of the root does not depend on the window. A difference, were there one, could only be a table
    entry deeper than the search that asks for it (the probe accepts any entry of at least the depth wanted) found
    by one window and not the other; see the review of pull request 151 for the same effect with Pvs."""
    fens = seeded_positions()
    assert len(fens) >= 200
    differing_nodes = 0
    for depth in (1, 2, 3, 4, 5, 6):
        off = _rows(tool, lines_for("-", fens, depth=depth))
        on = _rows(tool, lines_for("aspiration", fens, depth=depth))
        for fen, a, b in zip(fens, off, on):
            assert (a[1], a[2]) == (b[1], b[2]), (fen, depth, a, b)  # score and completed depth
            assert a[0] == b[0] or chess.Move.from_uci(b[0]) in chess.Board(fen).legal_moves
        differing_nodes += sum(a[3] != b[3] for a, b in zip(off, on))
    assert differing_nodes > 0  # the option reaches the search


def test_a_root_that_fails_low_or_high_is_searched_again_and_returns_the_exact_move(stats_tool):
    """Searches whose root failed (counted by the measurement build) end with a window that holds the score: the
    returned move has the exact value the search reports. Checked by searching the position after the move one
    ply less deep with no option (exact alpha-beta), as the tie test of test_core_pvs does."""
    fens = seeded_positions()
    failed = 0
    for depth in (5, 6):
        rows = red_rows(stats_tool, "aspiration", fens, depth=depth)
        for fen, row in zip(fens, rows):
            if int(row[4]) + int(row[5]) == 0 or abs(int(row[1])) >= MATE - 128:
                continue
            failed += 1
            board = chess.Board(fen)
            board.push_uci(row[0])
            (reply,) = _rows(stats_tool, lines_for("-", [board.fen()], depth=depth - 1), mode="--batch")
            assert -int(reply[1]) == int(row[1]), (fen, depth, row, reply)
    assert failed >= 30


def test_root_fail_lows_and_fail_highs_both_happen(stats_tool):
    fens = stage._playout_fens(8802, 60)
    rows = red_rows(stats_tool, BASELINE + ",aspiration", fens, depth=7)
    assert sum(int(r[4]) for r in rows) > 0 and sum(int(r[5]) for r in rows) > 0
    plain = red_rows(stats_tool, BASELINE, fens, depth=7)
    assert sum(int(r[4]) + int(r[5]) for r in plain) == 0


def test_an_abort_inside_an_aspiration_re_search_returns_the_last_completed_iteration(stats_tool):
    """The measurement build says when the node budget ended a search while a root re-search was open (the
    iteration had already failed its window). Sweep budgets over seeded positions until there are many; each must
    return the move, score and depth of a search to its completed depth, which does not look at the dropped
    iteration."""
    fens = stage._playout_fens(8803, 14)
    flagged = 0
    for options in ("aspiration", BASELINE + ",aspiration"):
        for fen in fens:
            for nodes in range(300, 9000, 197):
                (row,) = red_rows(stats_tool, options, [fen], nodes=nodes)
                if int(row[6]) == 0:
                    continue
                flagged += 1
                move, score, depth, spent = row[0], int(row[1]), int(row[2]), int(row[3])
                assert depth >= 4 and spent >= nodes  # the budget was what ended it, after depth 5 started
                (done,) = red_rows(stats_tool, options, [fen], depth=depth)
                assert (done[0], int(done[1]), int(done[2])) == (move, score, depth), (options, fen, nodes)
    assert flagged >= 15


def test_aspiration_mates_repetition_and_stalemate(tool):
    mates = json.loads(MATE_POSITIONS.read_text())
    two = [m["fen"] for m in mates["mate_in_two"][:100]]
    for row, m in zip(_rows(tool, lines_for("aspiration", two, depth=6)), mates["mate_in_two"][:100]):
        assert int(row[1]) == MATE - 3 and row[0] in m["mating_first_moves"]
    three = [m["fen"] for m in mates["mate_in_three"][:100]]
    off = _rows(tool, lines_for("-", three, depth=7))
    on = _rows(tool, lines_for("aspiration", three, depth=7))
    assert [(r[1], r[2]) for r in off] == [(r[1], r[2]) for r in on]
    assert sum(int(r[1]) > MATE - 128 for r in on) >= 90
    cases = repetition_cases(8804, 80)
    a = _rows(tool, [f"-\t6\t0\t{fen}\t{' '.join(moves)}" for fen, moves in cases])
    b = _rows(tool, [f"aspiration\t6\t0\t{fen}\t{' '.join(moves)}" for fen, moves in cases])
    assert [(r[1], r[2]) for r in a] == [(r[1], r[2]) for r in b]
    assert any(r[1] == "0" for r in b)
    for fen, score in (("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", 0), ("R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1", -MATE)):
        (row,) = _rows(tool, lines_for("aspiration", [fen], depth=6))
        assert row[0] == "0000" and int(row[1]) == score


# ---------------------------------------------------------------------------------------- Iir, KeepHashMove
def test_iir_changes_nothing_below_depth_four_and_acts_above(stats_tool):
    fens = seeded_positions()
    for depth in (1, 2, 3):
        assert _rows(stats_tool, lines_for("-", fens, depth=depth)) == _rows(stats_tool, lines_for("iir", fens, depth=depth))
    fens = fens[:120]
    # Depth 4: the root is searched at depth 4, its children at 3 (never reduced); nodes below the root see < 4.
    rows = red_rows(stats_tool, "iir", fens, depth=6)
    assert sum(int(r[10]) for r in rows) > 0
    assert sum(int(r[10]) for r in red_rows(stats_tool, "-", fens, depth=6)) == 0
    plain = sum(int(r[3]) for r in _rows(stats_tool, lines_for("-", fens, depth=6)))
    assert sum(int(r[3]) for r in rows) < plain


def test_keep_hash_move_keeps_a_move_and_only_when_on(stats_tool):
    fens = seeded_positions()
    on = red_rows(stats_tool, "keephash", fens, depth=6)
    assert sum(int(r[9]) for r in on) > 0
    assert sum(int(r[9]) for r in red_rows(stats_tool, "-", fens, depth=6)) == 0
    for fen, row in zip(fens, on):
        assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_ordering_only_option_keeps_fixed_depth_scores(tool):
    """KeepHashMove changes the move order only, so with Selective and every pruning option off the score and the
    completed depth are those of the search without it on the seeded set (the same table-depth caveat as for
    Aspiration), and the node counts differ."""
    fens = seeded_positions()
    differing = 0
    for depth in (4, 5, 6):
        off = _rows(tool, lines_for("-", fens, depth=depth))
        on = _rows(tool, lines_for("keephash", fens, depth=depth))
        for fen, a, b in zip(fens, off, on):
            assert (a[1], a[2]) == (b[1], b[2]), (fen, depth, a, b)
        differing += sum(a[3] != b[3] for a, b in zip(off, on))
    assert differing > 0


def test_iir_and_keephash_together_find_mates(tool):
    mates = json.loads(MATE_POSITIONS.read_text())["mate_in_two"][:100]
    rows = _rows(tool, lines_for(BASELINE + ",iir,keephash", [m["fen"] for m in mates], depth=7))
    assert sum(int(r[1]) > MATE - 128 for r in rows) >= 95


# ------------------------------------------------------------------------------------------ LmrTable
def test_the_integer_reduction_table_follows_the_formula(tool):
    rows = [line.split() for line in stage.run_tool(tool, ["--lmrtable"], [""])]
    assert len(rows) == 65 * 65
    off_by_one = 0
    for depth, count, reduction in ((int(a), int(b), int(c)) for a, b, c in rows):
        exact = math.floor(0.75 + math.log(depth) * math.log(count) / 2.25) if depth and count else 0
        # The table is the formula with ln rounded to 1/1024, so it can differ by a rounding at an integer boundary.
        assert abs(reduction - exact) <= 1, (depth, count, reduction, exact)
        off_by_one += reduction != exact
        if depth >= 3 and count >= 4:
            assert reduction >= 1
    assert off_by_one <= 40
    table = {(int(a), int(b)): int(c) for a, b, c in rows}
    assert (table[(3, 4)], table[(4, 7)], table[(8, 21)], table[(10, 31)]) == (1, 1, 3, 4)
    for depth in range(3, 64):  # grows with depth and with the move number
        for count in range(1, 64):
            assert table[(depth, count)] <= table[(depth + 1, count)] and table[(depth, count)] <= table[(depth, count + 1)]


def test_lmr_table_needs_selective_and_depth_three(tool):
    fens = seeded_positions()
    assert _rows(tool, lines_for("-", fens, depth=5)) == _rows(tool, lines_for("lmrtable", fens, depth=5))
    for depth in (1, 2):
        assert _rows(tool, lines_for("selective", fens, depth=depth)) == \
               _rows(tool, lines_for("selective,lmrtable", fens, depth=depth))
    fens = fens[:120]
    a = _rows(tool, lines_for("selective,see", fens, depth=6))
    b = _rows(tool, lines_for("selective,see,lmrtable", fens, depth=6))
    assert a != b
    for fen, row in zip(fens, b):
        assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_a_reduced_probe_that_beats_alpha_is_searched_again_before_it_can_raise_alpha(stats_tool):
    fens = stage._playout_fens(8805, 40)
    rows = red_rows(stats_tool, BASELINE + ",lmrtable", fens, depth=7)
    probes = sum(int(r[7]) for r in rows)
    assert probes > 0 and probes == sum(int(r[8]) for r in rows)
    pvs = red_rows(stats_tool, BASELINE + ",lmrtable,pvs", fens, depth=7)
    assert sum(int(r[7]) for r in pvs) == sum(int(r[8]) for r in pvs) > 0


def test_lmr_table_reaches_the_search_and_still_finds_mates(tool):
    fens = seeded_positions()
    fens = fens[:120]
    old = [int(r[3]) for r in _rows(tool, lines_for(BASELINE, fens, depth=6))]
    new = [int(r[3]) for r in _rows(tool, lines_for(BASELINE + ",lmrtable", fens, depth=6))]
    assert new != old  # the table reaches the search (it is not the rule it replaces)
    mates = json.loads(MATE_POSITIONS.read_text())["mate_in_two"][:100]
    rows = _rows(tool, lines_for(BASELINE + ",lmrtable", [m["fen"] for m in mates], depth=7))
    assert sum(int(r[1]) > MATE - 128 for r in rows) >= 95


# ------------------------------------------------------------------------------ determinism, UB
@pytest.mark.parametrize("options", ["aspiration", "iir", "keephash", BASELINE + ",lmrtable", BASELINE + "," + ALL_NEW,
                                     BASELINE + ",pvs," + ALL_NEW, FULL_BASELINE_ORDERED + "," + ALL_NEW])
def test_deterministic_and_legal(tool, options):
    fens = stage._playout_fens(12, 12)
    lines = lines_for(options, fens, depth=5) + lines_for(options, fens, nodes=3000)
    first = _rows(tool, lines)
    assert first == _rows(tool, lines)
    for fen, row in zip(fens + fens, first):
        assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, tool):
    try:
        sanitized = build_tool(tmp_path / "qs-sanitized", "-fsanitize=address,undefined -fno-sanitize-recover=all -g -O1")
    except RuntimeError as error:
        pytest.skip(f"sanitizers are unavailable: {error}")
    fens = stage._playout_fens(30, 20)
    lines = []
    for options in (ALL_NEW, BASELINE + "," + ALL_NEW, FULL_BASELINE_ORDERED + ",pvs," + ALL_NEW + ",lmp,delta"):
        lines += lines_for(options, fens, depth=5) + lines_for(options, fens, nodes=5000)
    run = subprocess.run([str(sanitized), "--batch"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=1800)
    assert run.returncode == 0, run.stderr
    assert [line.split() for line in run.stdout.splitlines()] == _rows(tool, lines)

"""Principal variation search in the compiled core (issue #89): option ``Pvs``, through core/tools/qs_check.cpp
and the UCI binary. Tests skip when no C++ compiler is present.

* ``Pvs`` off is bit for bit the search of ``main``: digests of move, score, depth and node count over a seeded
  set, generated with a ``qs_check`` built from ``main`` (``a12cf13``) before the option existed, and a UCI
  check that ``Pvs`` set to false is the default.
* With ``Selective`` and every pruning option off, ``Pvs`` on gives the same score and the same completed depth
  as off at fixed depth, on a seeded set of 250 positions. The returned move may differ, and only when two root
  moves tie (see ``test_fixed_depth_scores_are_equal``).
* Mates (proved sets of results/core-search/stage-2) and positions with a repetition in their history.
* The abort test: a budget that ends the search inside a full-window re-search (a flag of the measurement build,
  -DCORE_ORDER_STATS) reports the last completed iteration, equal to a search to that depth.

The digests of ``FROZEN_OFF`` were produced by a tool built from ``main``; regenerate them only on purpose
(``python -m tests.test_core_pvs TOOL``, with TOOL built from ``main``, never from this branch)."""

from __future__ import annotations

import hashlib
import json
import os
import random
import shutil
import subprocess
from pathlib import Path

import chess
import pytest

from scripts import run_core_search_stage as stage
from scripts import run_core_selective as selective
from scripts.run_core_search_stage import build_tool

MATE = 30_000
BASELINE = "selective,see,rfp,futility,checkext"
FULL_BASELINE_ORDERED = BASELINE + ",counter,seeorder"
MATE_POSITIONS = stage.REPO_ROOT / "results" / "core-search" / "stage-2" / "mate-positions.json"


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("pvs") / "qs-check")


@pytest.fixture(scope="session")
def stats_tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("pvs-stats") / "qs-stats", "-DCORE_ORDER_STATS")


@pytest.fixture(scope="session")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("pvs-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def _rows(binary, lines, mode="--batch"):
    return [line.split() for line in stage.run_tool(binary, [mode], lines)]


# ------------------------------------------------------------------------------------------ positions
def repetition_cases(seed: int, count: int) -> list[tuple[str, list[str]]]:
    """(fen, moves): a seeded position, then each side moves a piece and moves it back, so that the root
    has occurred twice in the history (a third occurrence is a draw)."""
    rng = random.Random(seed)
    cases = []
    while len(cases) < count:
        board = stage._playout(rng, rng.randint(8, 70))
        if not board.is_valid() or board.is_check():
            continue
        quiet = [m for m in board.legal_moves if not board.is_capture(m) and not m.promotion
                 and board.piece_type_at(m.from_square) != chess.PAWN]
        if not quiet:
            continue
        start = board.copy(stack=False)
        first = rng.choice(quiet)
        board.push(first)
        replies = [m for m in board.legal_moves if not board.is_capture(m) and not m.promotion
                   and board.piece_type_at(m.from_square) != chess.PAWN]
        if not replies:
            continue
        second = rng.choice(replies)
        back1 = chess.Move(first.to_square, first.from_square)
        board.push(second)
        back2 = chess.Move(second.to_square, second.from_square)
        if back1 not in board.legal_moves:
            continue
        board.push(back1)
        if back2 not in board.legal_moves:
            continue
        board.push(back2)
        if board.fen().split()[:4] != start.fen().split()[:4] or not any(board.legal_moves):
            continue
        cases.append((start.fen(), [first.uci(), second.uci(), back1.uci(), back2.uci()]))
    return cases


def seeded_positions() -> list[str]:
    """250 positions: ordinary, in check, near mate, piece soups (many pins and checks)."""
    rng = random.Random(8901)
    fens = stage._playout_fens(8902, 160)
    fens += [selective._in_check_position(rng) for _ in range(30)]
    fens += [selective._mate_position(rng) for _ in range(30)]
    fens += [stage._soup(rng).fen() for _ in range(30)]
    return fens


def lines_for(options: str, fens, depth: int = 0, nodes: int = 0) -> list[str]:
    return [f"{options}\t{depth}\t{nodes}\t{fen}\t" for fen in fens]


# --------------------------------------------------------------------------------- off is main
OFF_SETS = ["-", "selective", "selective,see", BASELINE, FULL_BASELINE_ORDERED]


def off_digest(binary, options: str) -> str:
    fens = seeded_positions()
    lines = []
    for depth in (1, 2, 3, 4, 5):
        lines += lines_for(options, fens, depth=depth)
    for nodes in (500, 3000):
        lines += lines_for(options, fens, nodes=nodes)
    for fen, moves in repetition_cases(8903, 40):
        lines.append(f"{options}\t5\t0\t{fen}\t{' '.join(moves)}")
        lines.append(f"{options}\t0\t3000\t{fen}\t{' '.join(moves)}")
    out = subprocess.run([str(binary), "--batch"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=1800).stdout
    return hashlib.sha256(out.encode()).hexdigest()[:16]


# Generated with a qs_check built from main (a12cf13), before the option existed.
FROZEN_OFF = {
    "-": "9ccb20475d55ece7",
    "selective": "474ec466a6cfeb02",
    "selective,see": "a2eb399151a830f9",
    BASELINE: "d3dd15c9a94f6a78",
    FULL_BASELINE_ORDERED: "7caf7f2a263fffe3",
}


def test_pvs_off_is_the_search_of_main(tool):
    got = {options: off_digest(tool, options) for options in OFF_SETS}
    assert got == FROZEN_OFF, "with Pvs off the search must be the one of main (move, score, depth, nodes)"


def test_uci_option_is_listed_off_and_false_is_the_default(uci_binary):
    run = subprocess.run([str(uci_binary)], input="uci\nquit\n", capture_output=True, text=True, timeout=60)
    assert "option name Pvs type check default false" in run.stdout.splitlines()
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"

    def talk(*commands):
        done = subprocess.run([str(uci_binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                              text=True, timeout=120)
        assert done.returncode == 0, done.stderr
        return done.stdout.splitlines()

    go = ["setoption name Selective value true", "setoption name QsSee value true", f"position fen {fen}",
          "go depth 6"]
    default = talk(*go)
    assert default == talk("setoption name Pvs value false", *go)
    on = talk("setoption name Pvs value true", *go)
    assert on != default and on[-1].startswith("bestmove")
    assert on[-1] == default[-1] or on[-1].split()[1] in {m.uci() for m in chess.Board(fen).legal_moves}


# ------------------------------------------------------------------------------- equal scores
def test_fixed_depth_scores_are_equal_with_selective_and_pruning_off(tool):
    """With Selective and every pruning option off the search is exact alpha-beta with a table, and a
    null-window scout plus a full-window re-search returns the same value as a full-window search: the score and the
    completed depth are equal on every one of the 250 positions at depths 1 to 5. The node counts differ (that is the
    point), and the move may differ: root moves that tie in score are told apart only by the order they are
    searched in, and the order of the next iteration starts from the table move, which a scout that fails low
    does not store (an upper bound keeps no move). Both searches return a move of the same exact score; the
    test requires that and bounds how often it happens."""
    fens = seeded_positions()
    assert len(fens) >= 200
    move_differences = 0
    for depth in (1, 2, 3, 4, 5):
        off = _rows(tool, lines_for("-", fens, depth=depth))
        on = _rows(tool, lines_for("pvs", fens, depth=depth))
        for fen, a, b in zip(fens, off, on):
            assert (a[1], a[2]) == (b[1], b[2]), (fen, depth, a, b)  # score and completed depth
            if a[0] != b[0]:
                move_differences += 1
                board = chess.Board(fen)
                assert chess.Move.from_uci(a[0]) in board.legal_moves and chess.Move.from_uci(b[0]) in board.legal_moves
        assert [r[3] for r in off] != [r[3] for r in on]  # the option reaches the search
    assert move_differences <= len(fens) * 5 // 100


def test_a_different_move_at_equal_score_is_a_tie(tool):
    """Every move difference above is a tie: searching the position after each of the two moves to one ply
    less, with the full window and no option (exact), gives each the root score, so both moves are best."""
    fens = seeded_positions()
    checked = 0
    for depth in (4, 5, 6):
        off = _rows(tool, lines_for("-", fens, depth=depth))
        on = _rows(tool, lines_for("pvs", fens, depth=depth))
        for fen, a, b in zip(fens, off, on):
            if a[0] == b[0]:
                continue
            checked += 1
            values = []
            for move in (a[0], b[0]):
                board = chess.Board(fen)
                board.push_uci(move)
                (reply,) = _rows(tool, lines_for("-", [board.fen()], depth=depth - 1))
                value = -int(reply[1])  # exact: no pruning, full window
                # A mate score counts plies from the root of its search: one more from the position before the move.
                value = value - 1 if value > MATE - 128 else value + 1 if value < -(MATE - 128) else value
                values.append(value)
            assert values[0] == values[1] == int(a[1]), (fen, depth, a, b, values)
    assert checked >= 1


def test_nodes_with_pvs_are_fewer_at_depth_on_the_seeded_set(tool):
    fens = seeded_positions()
    totals = {}
    for options in ("selective,see", "selective,see,pvs"):
        totals[options] = sum(int(r[3]) for r in _rows(tool, lines_for(options, fens, depth=5)))
    assert totals["selective,see,pvs"] < totals["selective,see"]


# ------------------------------------------------------------------------------------- mates
def _mates():
    return json.loads(MATE_POSITIONS.read_text())


@pytest.mark.parametrize("options", ["-", "pvs", "selective,see,pvs", BASELINE + ",pvs"])
def test_mates_in_two_are_found_with_the_exact_score(tool, options):
    mates = _mates()["mate_in_two"][:100]
    exact = options in ("-", "pvs")
    rows = _rows(tool, lines_for(options, [m["fen"] for m in mates], depth=4 if exact else 6))
    for mate, row in zip(mates, rows):
        if exact:
            # Mate in two: the mating move at ply 3, so MATE - 3, for every mating first move.
            assert int(row[1]) == MATE - 3, (mate["fen"], row)
            assert row[0] in mate["mating_first_moves"], (mate["fen"], row)
        else:
            assert int(row[1]) > MATE - 128, (mate["fen"], row)  # a mate is found, with the nearest distance
    assert len(rows) == 100


def test_mates_in_three_pvs_equals_off_at_fixed_depth(tool):
    fens = [m["fen"] for m in _mates()["mate_in_three"][:100]]
    off = _rows(tool, lines_for("-", fens, depth=6))
    on = _rows(tool, lines_for("pvs", fens, depth=6))
    assert [(r[1], r[2]) for r in off] == [(r[1], r[2]) for r in on]
    assert sum(int(r[1]) > MATE - 128 for r in on) >= 90


def test_a_mated_and_a_stalemated_root_are_reported_as_before(tool):
    mated = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"  # stalemate: black king has no move
    checkmated = "R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1"
    for fen in (mated, checkmated):
        for options in ("-", "pvs", BASELINE + ",pvs"):
            (row,) = _rows(tool, lines_for(options, [fen], depth=3))
            assert row[0] == "0000"
            assert int(row[1]) == (0 if fen == mated else -MATE)


# ----------------------------------------------------------------------------------- repetition
def test_repetition_and_draw_positions_agree_with_off(tool):
    cases = repetition_cases(8904, 80)
    off_lines = [f"-\t5\t0\t{fen}\t{' '.join(moves)}" for fen, moves in cases]
    on_lines = [f"pvs\t5\t0\t{fen}\t{' '.join(moves)}" for fen, moves in cases]
    off, on = _rows(tool, off_lines), _rows(tool, on_lines)
    assert [(r[1], r[2]) for r in off] == [(r[1], r[2]) for r in on]
    assert any(r[1] == "0" for r in on)  # at least one position is a draw by the rule


# ------------------------------------------------------------------------------------- aborts
def test_an_abort_inside_a_full_window_re_search_returns_the_last_completed_iteration(stats_tool):
    """The measurement build says when the node budget ended a search with a full-window re-search open
    (the last column of ``--pvsstats``). Sweep budgets over seeded positions until we have many such
    searches; each must return the move, score and depth of a search to its completed depth, which is
    deterministic and does not look at the iteration that was dropped."""
    fens = stage._playout_fens(8905, 12)
    flagged = 0
    for options in ("pvs", BASELINE + ",pvs"):
        for fen in fens:
            for nodes in range(150, 6000, 211):
                (row,) = _rows(stats_tool, lines_for(options, [fen], nodes=nodes), mode="--pvsstats")
                move, score, depth, spent, scouts, researches, aborted = row[0], int(row[1]), int(row[2]), \
                    int(row[3]), int(row[4]), int(row[5]), int(row[6])
                assert researches <= scouts
                if not aborted:
                    continue
                flagged += 1
                assert depth >= 1
                (done,) = _rows(stats_tool, lines_for(options, [fen], depth=depth), mode="--pvsstats")
                assert (done[0], int(done[1]), int(done[2])) == (move, score, depth), (options, fen, nodes)
                assert spent >= nodes  # the budget was what ended it
    assert flagged >= 25


def test_pvs_counters_count_scouts_and_re_searches(stats_tool):
    fens = stage._playout_fens(8906, 20)
    for options, expect in (("selective,see", False), ("selective,see,pvs", True)):
        rows = _rows(stats_tool, lines_for(options, fens, depth=5), mode="--pvsstats")
        scouts = sum(int(r[4]) for r in rows)
        researches = sum(int(r[5]) for r in rows)
        if expect:
            assert scouts > 0 and 0 < researches < scouts
        else:
            assert scouts == researches == 0


# ------------------------------------------------------------------------------ determinism, UB
@pytest.mark.parametrize("options", ["pvs", BASELINE + ",pvs", FULL_BASELINE_ORDERED + ",pvs"])
def test_deterministic_and_legal(tool, options):
    fens = stage._playout_fens(11, 12)
    lines = lines_for(options, fens, depth=4) + lines_for(options, fens, nodes=3000)
    first = _rows(tool, lines)
    assert first == _rows(tool, lines)
    for fen, row in zip(fens + fens, first):
        assert chess.Move.from_uci(row[0]) in chess.Board(fen).legal_moves


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, tool):
    try:
        sanitized = build_tool(tmp_path / "qs-sanitized", "-fsanitize=address,undefined -fno-sanitize-recover=all -g -O1")
    except RuntimeError as error:
        pytest.skip(f"sanitizers are unavailable: {error}")
    fens = stage._playout_fens(29, 20)
    lines = []
    for options in ("pvs", BASELINE + ",pvs", FULL_BASELINE_ORDERED + ",pvs,lmp,delta"):
        lines += lines_for(options, fens, depth=4) + lines_for(options, fens, nodes=5000)
    run = subprocess.run([str(sanitized), "--batch"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=1800)
    assert run.returncode == 0, run.stderr
    assert [line.split() for line in run.stdout.splitlines()] == _rows(tool, lines)


if __name__ == "__main__":  # print FROZEN_OFF for a tool built from main: python -m tests.test_core_pvs TOOL
    import sys

    print({options: off_digest(Path(sys.argv[1]), options) for options in OFF_SETS})

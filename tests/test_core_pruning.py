"""The shallow-pruning options (Rfp, Futility, Lmp), the check extension (CheckExt) and
QsDeltaChecks of issue #109, stage 2, through core/tools/qs_check.cpp and the UCI binary.
Tests skip when no C++ compiler is present.

Besides the behaviour tests, ``test_results_over_a_seeded_set_are_frozen`` records a digest of
every move, score, depth and node count of each option over a seeded set (positions in check,
near mate, thrown on the board, and ordinary ones): the search is deterministic, so any change
to a margin, a depth limit, a guard or a sign shows up there. Regenerate the digests
(``python -m tests.test_core_pruning``) only on purpose, and say so in the pull request."""

from __future__ import annotations

import hashlib
import os
import random
import shutil
import subprocess

import pytest

from scripts import run_core_search_stage as stage
from scripts import run_core_selective as selective
from scripts.run_core_search_stage import build_tool

NEW_OPTIONS = ["Rfp", "Futility", "Lmp", "CheckExt", "QsDeltaChecks"]
SINGLE = ["rfp", "futility", "lmp", "checkext"]
# Positions with no check available within a few plies: pawns only, kings far away.
NO_CHECKS_FEN = "4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 1"
# Perpetual-check material: a queen against exposed kings; many checking lines.
CHECKING_FENS = [
    "6k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1",
    "7k/6pp/8/8/8/8/5PPP/R2Q2K1 w - - 0 1",
    "r5k1/5ppp/8/8/8/2q5/5PPP/3Q2K1 w - - 0 1",
    "3r2k1/5ppp/8/8/8/8/5PPP/3QR1K1 b - - 0 1",
]
EXTENSION_FINDS_MATE = ["3R4/1k6/4Q3/8/8/3P4/1PK5/8 w - - 9 52", "8/1p6/2b5/5kp1/8/8/7K/4q3 b - - 7 40",
                        "8/2r5/6kp/8/5q2/8/6K1/8 b - - 27 53"]
# Found by a seeded search: the search with QsDelta alone misses a mate (or changes the score)
# that the search with every option off finds, and QsDeltaChecks restores the result exactly.
DELTA_CHECK_CASES = [
    ("1n3B2/2B5/Q7/8/8/1p3K2/1k1N4/5N2 w - - 0 1", 3),
    ("8/7Q/6r1/1K6/6RQ/8/4k3/1B2q3 w - - 0 1", 3),
]


def _compiler():
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    _compiler()
    return build_tool(tmp_path_factory.mktemp("pruning") / "qs-check")


@pytest.fixture(scope="session")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("pruning-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=stage.REPO_ROOT, capture_output=True,
                           text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def _rows(binary, lines):
    return [line.split() for line in stage.run_tool(binary, ["--batch"], lines)]


def _one(binary, options, fen, depth=0, nodes=0):
    (row,) = _rows(binary, [f"{options}\t{depth}\t{nodes}\t{fen}\t"])
    return row[0], int(row[1]), int(row[2]), int(row[3])


def frozen_positions() -> list[str]:
    rng = random.Random(4242)
    fens = stage._playout_fens(4243, 40)
    fens += [selective._in_check_position(rng) for _ in range(30)]
    fens += [selective._mate_position(rng) for _ in range(20)]
    fens += [stage._soup(rng).fen() for _ in range(20)]
    return fens


# Every option alone and the whole set, on top of Selective and QsSee, plus the capture-search ones.
FROZEN_SETS = ["selective,see,rfp", "selective,see,futility", "selective,see,lmp", "selective,see,checkext",
               "selective,see,delta,deltachecks", "see,delta,rfp,futility,lmp,checkext", "delta,deltachecks"]


def digest(binary, options, fens) -> str:
    lines = []
    for depth in (1, 2, 3, 4, 5, 6):
        lines += [f"{options}\t{depth}\t0\t{fen}\t" for fen in fens]
    for nodes in (500, 3000):
        lines += [f"{options}\t0\t{nodes}\t{fen}\t" for fen in fens]
    out = subprocess.run([str(binary), "--batch"], input="\n".join(lines) + "\n", capture_output=True,
                         text=True, timeout=900).stdout
    return hashlib.sha256(out.encode()).hexdigest()[:16]


FROZEN = {
    "selective,see,rfp": "f23871a0c890a15a",
    "selective,see,futility": "a0567e4255996b84",
    "selective,see,lmp": "4e4b980c9d821fbb",
    "selective,see,checkext": "24fd4773a6a84522",
    "selective,see,delta,deltachecks": "9477ec73b8c48caa",
    "see,delta,rfp,futility,lmp,checkext": "a4a2b6eecde6ae96",
    "delta,deltachecks": "57891ec2afdb73a5",
}


def test_options_listed_and_off_by_default(uci_binary):
    run = subprocess.run([str(uci_binary)], input="uci\nquit\n", capture_output=True, text=True, timeout=60)
    for name in NEW_OPTIONS:
        assert f"option name {name} type check default false" in run.stdout.splitlines()


def test_uci_setoption_false_is_the_default(uci_binary):
    fen = "r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9"

    def talk(*commands):
        run = subprocess.run([str(uci_binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                             text=True, timeout=120)
        assert run.returncode == 0, run.stderr
        return run.stdout.splitlines()

    go = ["setoption name Selective value true", "setoption name QsSee value true", f"position fen {fen}",
          "go depth 6"]
    default = talk(*go)
    explicit = talk(*[f"setoption name {n} value false" for n in NEW_OPTIONS], *go)
    assert default == explicit
    for name in ("Rfp", "Futility", "Lmp", "CheckExt"):
        on = talk(f"setoption name {name} value true", *go)
        assert on != default, name  # the option reaches the search
        assert on[-1].startswith("bestmove")


@pytest.mark.parametrize("option", SINGLE)
def test_deterministic(tool, option):
    fens = stage._playout_fens(11, 12)
    lines = [f"selective,see,{option}\t4\t0\t{fen}\t" for fen in fens]
    lines += [f"selective,see,{option}\t0\t3000\t{fen}\t" for fen in fens]
    assert _rows(tool, lines) == _rows(tool, lines)


def test_pruning_options_save_nodes_on_a_seeded_set(tool):
    fens = stage._playout_fens(5, 40)
    totals = {}
    for options in ("selective,see", "selective,see,rfp", "selective,see,futility", "selective,see,lmp"):
        totals[options] = sum(int(r[3]) for r in _rows(tool, [f"{options}\t5\t0\t{fen}\t" for fen in fens]))
    for options in list(totals)[1:]:
        assert totals[options] < totals["selective,see"], options


def test_check_extension_changes_nothing_where_no_check_can_occur(tool):
    """The extension applies only in check: with no check possible within the horizon the search is
    the same, node for node."""
    for depth in (2, 3):
        assert _one(tool, "selective,see,checkext", NO_CHECKS_FEN, depth) == _one(tool, "selective,see", NO_CHECKS_FEN, depth)


@pytest.mark.parametrize("fen", EXTENSION_FINDS_MATE)
def test_check_extension_sees_a_mate_beyond_the_depth(tool, fen):
    """Mates in two (proved by exhaustive search) that the depth 2 search misses and the one with the
    extension of the checks finds."""
    base = _one(tool, "selective,see", fen, 2)
    extended = _one(tool, "selective,see,checkext", fen, 2)
    assert abs(base[1]) < 29_000 and extended[1] == 29_997


@pytest.mark.parametrize("fen", CHECKING_FENS)
def test_check_extension_is_bounded_by_depth_and_by_the_node_budget(tool, fen):
    """Whatever the checks, the extension cannot run away: an unlimited search to depth 1 to 3 ends,
    and a deep one stops at its node budget (the first iteration is never aborted, so this also
    shows that it is finite)."""
    for depth in (1, 2, 3):
        run = subprocess.run([str(tool), "--batch"], input=f"selective,see,checkext\t{depth}\t0\t{fen}\t\n",
                             capture_output=True, text=True, timeout=120)
        assert run.returncode == 0
        assert int(run.stdout.split()[3]) < 5_000_000
    row = _one(tool, "selective,see,checkext", fen, 64, 50_000)
    assert 50_000 <= row[3] < 51_000


@pytest.mark.parametrize("fen, depth", DELTA_CHECK_CASES)
def test_delta_checks_keeps_a_checking_capture_that_delta_alone_skips(tool, fen, depth):
    off = _one(tool, "-", fen, depth)[:2]
    assert _one(tool, "delta", fen, depth)[:2] != off  # the weakness QsDeltaChecks exists for
    assert _one(tool, "delta,deltachecks", fen, depth)[:2] == off
    # Without QsDelta the option does nothing.
    assert _one(tool, "deltachecks", fen, depth) == _one(tool, "-", fen, depth)


@pytest.mark.parametrize("options", ["selective,see,rfp,futility,lmp,checkext", "rfp,futility,lmp,checkext"])
def test_a_forced_mate_in_one_and_in_two_is_found(tool, options):
    for fen, move in (("6k1/5ppp/8/8/8/8/8/3R2K1 w - - 0 1", "d1d8"),
                      ("6k1/5ppp/8/8/8/2n5/8/3R2K1 w - - 0 1", "d1d8")):
        got = _one(tool, options, fen, 0, 20_000)
        assert got[0] == move and got[1] > 29_000


def test_the_evasion_of_a_check_is_always_searched(tool):
    """Rd8+ leaves Black one evasion (Qxd8): nothing may prune it."""
    for options in ("rfp,futility,lmp,checkext", "selective,see,rfp,futility,lmp,checkext"):
        move, score, *_ = _one(tool, options, "q5k1/5ppp/4N3/8/8/8/8/3R2K1 w - - 0 1", 3)
        assert move == "d1d8" and abs(score) < 1000


@pytest.mark.parametrize("fen, depth, expected", [
    # Found by a seeded search over thrown-on-the-board positions: the node count moves when the
    # depth ceiling of Rfp (4) moves in either direction.
    ("2K5/4Bb2/6rk/8/3r4/8/p3n3/8 b - - 0 1", 5, ("a2a1q", 2303, 5, 3905)),
    ("3n2n1/8/8/5K2/8/3p1k2/2N1b3/7r b - - 0 1", 6, ("d3c2", 2352, 6, 3590)),
])
def test_rfp_depth_ceiling(tool, fen, depth, expected):
    assert _one(tool, "selective,see,rfp", fen, depth) == expected


# Issue 129: tests that name the guards, so that regenerating the digest cannot hide a broken one.
# Each row (option, position, depth, move, score, depth, nodes) was found by a seeded search over
# the proved mates and over seeded and thrown-on-the-board positions as one where removing the named
# guard changes the row; the rows were recorded from the guarded search.
#   mate bound: with a mate score as alpha or beta no pruning may happen (mutation: drop
#   `not_mate_bound(alpha)` / `not_mate_bound(beta)` from `prunable`);
#   principal line: nothing on the chain of first moves is pruned (mutation: drop `!pv`; for `Rfp`
#   and `Futility` that guard is redundant, the chain has an open bound, so only `Lmp` shows it);
#   Lmp count: counted per node (mutation: `static int quiet_seen`) and quiet moves only (mutation:
#   captures counted too).
MATE_BOUND_ROWS = [
    ("rfp", "5k2/8/P7/7Q/3P4/1R6/8/5K2 w - - 11 48", 5, ("b3b7", 29997, 5, 17989)),
    ("futility", "5k2/8/P3P3/8/3K4/8/6Q1/8 w - - 2 54", 5, ("g2b7", 29995, 5, 6055)),
    ("lmp", "5k2/8/P3P3/8/3K4/8/6Q1/8 w - - 2 54", 5, ("g2b7", 29995, 5, 6693)),
    ("lmp", "8/7p/8/8/6k1/8/4r3/7K b - - 11 55", 3, ("g4g3", 29997, 3, 584)),
]
PRINCIPAL_LINE_ROWS = [
    ("lmp", "8/5b2/3k4/8/1p6/8/3K4/8 w - - 0 42", 4, ("d2d3", -448, 4, 255)),
    ("lmp", "8/5b2/3k4/8/1p6/8/3K4/8 w - - 0 42", 5, ("d2d3", -447, 5, 559)),
]
LMP_COUNT_ROWS = [  # the count restarts at every node
    ("lmp", "8/5b2/3k4/8/1p6/8/3K4/8 w - - 0 42", 4, ("d2d3", -448, 4, 255)),
    ("lmp", "8/5b2/3k4/8/1p6/8/3K4/8 w - - 0 42", 5, ("d2d3", -447, 5, 559)),
]
LMP_CAPTURES_ROWS = [  # captures do not count toward the limit
    ("lmp", "8/8/2p5/7K/1N3k2/8/8/8 w - - 3 44", 3, ("h5h4", 139, 3, 261)),
    ("lmp", "1r4k1/p7/6K1/1r2PP2/4b3/8/8/8 b - - 2 37", 3, ("b5e5", 1392, 3, 655)),
    ("lmp", "1r4k1/p7/6K1/1r2PP2/4b3/8/8/8 b - - 2 37", 4, ("b5e5", 1427, 4, 2083)),
]


@pytest.mark.parametrize("option, fen, depth, expected", MATE_BOUND_ROWS + PRINCIPAL_LINE_ROWS + LMP_COUNT_ROWS
                         + LMP_CAPTURES_ROWS)
def test_the_named_guards_of_the_pruning_options(tool, option, fen, depth, expected):
    assert _one(tool, f"selective,see,{option}", fen, depth) == expected


# Issue 128: Lmp spares a quiet move of an attacked piece (the other side attacks the square it
# stands on). Rows from the search with the exemption; each differs from the search without it,
# from one that spares only unattacked pieces, and from one that asks about its own side's attackers.
LMP_ATTACKED_ROWS = [
    ("lmp", "4k3/8/3R4/6P1/5n2/8/8/6K1 w - - 0 45", 4, ("g5g6", 359, 4, 759)),
    ("lmp", "4k3/8/3R4/6P1/5n2/8/8/6K1 w - - 0 45", 5, ("g5g6", 364, 5, 1366)),
    ("lmp", "8/4k3/8/8/2Q5/3P4/2K3n1/8 b - - 0 44", 5, ("g2e3", -129, 5, 767)),
]


@pytest.mark.parametrize("option, fen, depth, expected", LMP_ATTACKED_ROWS)
def test_lmp_does_not_skip_a_quiet_move_of_an_attacked_piece(tool, option, fen, depth, expected):
    assert _one(tool, f"selective,see,{option}", fen, depth) == expected


def test_results_over_a_seeded_set_are_frozen(tool):
    fens = frozen_positions()
    got = {options: digest(tool, options, fens) for options in FROZEN_SETS}
    assert got == FROZEN, "the search changed; if that was intended, regenerate FROZEN (see the module docstring)"


def test_clean_under_address_and_undefined_behaviour_sanitizers(tmp_path, tool):
    try:
        sanitized = build_tool(tmp_path / "qs-sanitized", "-fsanitize=address,undefined -fno-sanitize-recover=all -g -O1")
    except RuntimeError as error:
        pytest.skip(f"sanitizers are unavailable: {error}")
    fens = stage._playout_fens(29, 25) + CHECKING_FENS + [NO_CHECKS_FEN]
    lines = []
    for options in ("selective,see,rfp,futility,lmp,checkext,delta,deltachecks", "rfp,futility,lmp,checkext"):
        lines += [f"{options}\t4\t0\t{fen}\t" for fen in fens] + [f"{options}\t0\t5000\t{fen}\t" for fen in fens]
        lines += [f"{options}\t64\t4000\t{fen}\t" for fen in CHECKING_FENS]
    run = subprocess.run([str(sanitized), "--batch"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                         timeout=900)
    assert run.returncode == 0, run.stderr
    assert [line.split() for line in run.stdout.splitlines()] == _rows(tool, lines)


if __name__ == "__main__":  # print the digests to paste into FROZEN
    import sys
    import tempfile

    with tempfile.TemporaryDirectory() as directory:
        binary = build_tool(__import__("pathlib").Path(directory) / "qs-check")
        positions = frozen_positions()
        print({options: digest(binary, options, positions) for options in FROZEN_SETS}, file=sys.stdout)

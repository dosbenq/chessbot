"""The shallow-pruning options (Rfp, Futility, Lmp), the check extension (CheckExt) and
QsDeltaChecks of issue #109, stage 2, through core/tools/qs_check.cpp and the UCI binary.
Tests skip when no C++ compiler is present.

The guards of the pruning rules (mate bound, principal line, the count of quiet moves, the spared
attacked piece) are tested as properties, by comparing two searches (see "Issues 129 and 138" below).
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
    "selective,see,lmp": "8db1f0c83d50d9fc",
    "selective,see,checkext": "24fd4773a6a84522",
    "selective,see,delta,deltachecks": "9477ec73b8c48caa",
    "see,delta,rfp,futility,lmp,checkext": "357c8f2744ffd448",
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


# Issues 129 and 138: tests that name the guards. Each states a property by comparing two searches
# (the option on and the same search with it off), never a stored move, score or node count, so a
# deliberate change of a margin or of `lmp_base` does not break them (a change of the shape of the
# rules, such as the depth ceilings, may need other positions). Positions are inputs, found by seeded
# searches as ones where a mutation of the named guard breaks the property while the guarded search
# keeps it. Mutations (each one fails a test below): drop `not_mate_bound(alpha)` / `not_mate_bound(beta)`
# from `prunable`, or widen `not_mate_bound` to the whole mate range; drop `!pv`, or allow pruning on
# the principal line at depth 1; make `quiet_seen` static, count captures, or compare `index` to the
# limit; exempt a quiet move by the attacks on its destination square instead of its origin.
BASE = "selective,see"


def _compare(tool, option, fen, depth):
    """The row of the search with `option` on and the row of the same search with it off."""
    return _one(tool, f"{BASE},{option}", fen, depth), _one(tool, BASE, fen, depth)


# Mate bound: no pruning when alpha or beta is a mate score. After the root's first move scores a
# mate, every other root move is searched against that bound, so nothing below it may be pruned.
# With a mate in one the first move of every later iteration is that mate (it is the hash move) and
# the first iteration has no node deep enough to prune; so the search with the option on is the
# search with it off, node for node. The same holds where every move of the side to move is mated
# in one (the root's first move already puts the bound at -mate).
MATE_IN_ONE = [
    "8/8/4P1rQ/8/8/5k1K/8/1R5N b - - 0 1",
    "k2n1B2/8/8/b4P1n/Q5R1/8/1R6/2KN4 w - - 0 1",
    "3k4/P5R1/4R1r1/6p1/n3K2R/r7/8/1N2Q3 w - - 0 1",
]
MATED_IN_ONE = [
    "5n2/P7/K7/p7/8/3Q4/R7/4k3 b - - 0 1",
    "8/6R1/8/8/1R6/1Q3K1p/6P1/k7 b - - 0 1",
    "4Q3/7k/2K5/8/1N6/1p6/3R2R1/3N4 b - - 0 1",
]


@pytest.mark.parametrize("option", ["lmp", "rfp", "futility"])
@pytest.mark.parametrize("fen", MATE_IN_ONE + MATED_IN_ONE)
def test_nothing_is_pruned_against_a_mate_bound(tool, option, fen):
    on, off = _compare(tool, option, fen, 4)
    assert abs(off[1]) > 29_000  # the position is the kind it says
    assert on == off


# A pruned search must also keep the shortest mate (and the move) of the unpruned one. Each position
# was found by a seeded search over thrown-on-the-board positions with a proved mate as one where
# dropping the guard of that option loses it: Rfp prunes only against a finite beta, so for it the
# alpha guard is the one that counts; Futility only against a finite alpha, so for it the beta guard.
RFP_KEEPS_THE_MATE = [
    "8/8/1P3R2/7p/8/2R5/4K1k1/8 b - - 0 1",
    "1r6/1R6/kq6/4N3/K6r/R7/7P/6R1 w - - 0 1",
    "N2r4/2K3P1/5k2/7P/8/q7/8/1qn5 w - - 0 1",
]
FUTILITY_KEEPS_THE_MATE = [
    "8/8/2r2P2/8/1P3n2/2k5/n5Rp/2K5 w - - 0 1",
    "5k2/8/P3P3/8/3K4/8/6Q1/8 w - - 2 54",
    "3k4/8/1P6/2K3N1/6R1/8/8/2Q5 b - - 0 1",
]


@pytest.mark.parametrize("option, fen, depth", [("rfp", f, 4) for f in RFP_KEEPS_THE_MATE]
                         + [("futility", f, 5) for f in FUTILITY_KEEPS_THE_MATE[:2]]
                         + [("futility", FUTILITY_KEEPS_THE_MATE[2], 6)])
def test_a_pruned_search_keeps_the_mate_of_the_unpruned_one(tool, option, fen, depth):
    on, off = _compare(tool, option, fen, depth)
    assert abs(off[1]) > 29_000
    assert on[:2] == off[:2]


# The tests below compare Lmp on with Lmp off on positions where the guard decides the result: the
# position was found by a seeded search as one where the search with the guard intact equals the
# search without Lmp at EVERY value of `lmp_base` from 0 to 12 (so these tests do not depend on the
# constant: at 0 the limit of a depth-1 node is 1 quiet move, at 12 it is 13), while a search that
# lacks the guard differs at the shipped value. Whether Lmp fires on a given position is not
# asserted; a guard that holds makes it harmless there.
#
# Principal line: nothing on the chain of first moves from the root is pruned. Rfp and Futility never
# prune there anyway (the chain has an open bound), so only Lmp shows it. Two of the positions are
# in check at a chain node, which a pruning of the side in check would also change.
PRINCIPAL_LINE = [
    ("5NQ1/1p6/8/2P1k2N/8/8/3K2P1/8 b - - 0 1", 2),
    ("r1b2b1r/p1Bpkp1p/4n3/1p6/1P4Q1/8/P4PPP/RN2KBNR b KQ - 2 12", 2),
    ("r3k2b/p1pqp3/n2p4/1p6/3P2P1/3KP2p/PPP3PP/RN1Q1B1R w q - 2 15", 2),
    ("rn4nr/3pbkp1/5p2/2p1p2p/P5P1/4Pb2/2PPQK1P/RNq2R2 w - - 0 15", 2),
]


@pytest.mark.parametrize("fen, depth", PRINCIPAL_LINE)
def test_the_principal_line_is_not_pruned(tool, fen, depth):
    on, off = _compare(tool, "lmp", fen, depth)
    assert on[:2] == off[:2]


# Lmp counts the quiet moves of one node, restarting at every node, and only quiet moves.
LMP_PER_NODE = [
    ("2b4b/rp2p3/6k1/n1p5/P1P2P2/4P1K1/8/1R6 w - - 6 36", 2),
    ("1rb3n1/ppkpb3/n1pq1p2/5ppr/1PP3p1/3P4/P1QNPPP1/1R2KB1R b - - 3 16", 3),
]
LMP_QUIET_ONLY = [
    ("rn2k3/p1qpppb1/1pp5/7r/PP3P2/2N3PB/3P3P/R1B1K1Nb w q - 0 15", 2),
    ("1n2k2r/r1pqp2p/1p3ppn/8/7N/1PPP4/1PK1QPPP/1N3B1R w - - 0 15", 3),
    ("rnb1kb1r/1pqppppp/7n/p1p5/2P2N2/P1N5/1P1PPPPP/R1BQKB1R b KQkq - 2 5", 3),
    ("7r/3k3p/8/3N4/1ppp4/6Pr/1K6/8 w - - 2 33", 3),
]


@pytest.mark.parametrize("fen, depth", LMP_PER_NODE + LMP_QUIET_ONLY)
def test_lmp_counts_the_quiet_moves_of_one_node(tool, fen, depth):
    on, off = _compare(tool, "lmp", fen, depth)
    assert on[:2] == off[:2]


def test_lmp_count_does_not_outlive_a_search(tool):
    """Searches are independent: a batch gives the same rows whatever the order of its lines (true
    for any `lmp_base`; it compares the option with itself)."""
    lines = [f"{BASE},lmp\t3\t0\t{fen}\t" for fen in stage._playout_fens(10, 30)]
    assert _rows(tool, lines) == _rows(tool, lines[::-1])[::-1]


# Lmp spares a quiet move of an attacked piece (the other side attacks the square it stands on,
# not the square it moves to, nor one attacked by its own side), and a quiet move that gives check.
LMP_ATTACKED = [
    ("3b4/p2k4/1p3Bp1/5p2/1p5P/N4N2/2P5/3K3R b - - 5 33", 3),
    ("r1bqkb1r/p1pp1pp1/5Q2/4p2p/n1P5/N4NP1/PP1PPPBP/R1B1K2R b KQkq - 0 10", 3),
    ("2q1k1b1/4q3/8/8/1p5P/7P/4P3/1N1R3K w - - 0 1", 3),
    ("8/1b1p4/6NK/2k4P/3RP3/n5Q1/7P/3n4 w - - 1 40", 3),
]
LMP_CHECKS = [
    ("2bk4/1ppp4/8/4ppp1/8/3P1P2/3R4/4KBNq w - - 0 30", 3),
    ("8/2PK1P1p/4P3/p5r1/1k6/3q3p/R7/5rB1 w - - 0 1", 3),
    ("6K1/1P1p4/3R4/2QN4/8/5k2/3p4/b7 w - - 0 1", 3),
]


@pytest.mark.parametrize("fen, depth", LMP_ATTACKED + LMP_CHECKS)
def test_lmp_does_not_skip_a_quiet_move_of_an_attacked_piece_or_a_check(tool, fen, depth):
    on, off = _compare(tool, "lmp", fen, depth)
    assert on[:2] == off[:2]


def test_the_guard_positions_are_distinct():
    fens = (MATE_IN_ONE + MATED_IN_ONE + RFP_KEEPS_THE_MATE + FUTILITY_KEEPS_THE_MATE
            + [f for f, _ in PRINCIPAL_LINE + LMP_PER_NODE + LMP_QUIET_ONLY + LMP_ATTACKED + LMP_CHECKS])
    assert len(fens) == len(set(fens))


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

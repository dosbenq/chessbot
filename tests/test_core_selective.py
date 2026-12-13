"""The compiled core's selective search is the Python one, search for search.

``scripts/run_core_selective.py`` holds the seeded cases and the full 2,000-search
proof; these tests run a seeded sample of every category, so any one-sided change
to either search shows up here. The tests skip when no C++ compiler is present.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import chess
import pytest

from scripts.run_core_selective import (
    OFF_COUNTS,
    REVIEW_FEN,
    REVIEW_PARENT,
    SELECTIVE_COUNTS,
    build_check,
    compare,
    cpp_results,
    generate,
    python_results,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
SAMPLE_SCALE = 0.04  # about 80 selective and 25 selective-off searches


@pytest.fixture(scope="session")
def check_binary(tmp_path_factory):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    return build_check(tmp_path_factory.mktemp("check") / "search-check")


def _search(binary: Path, *args: str) -> list[str]:
    run = subprocess.run([str(binary), *args], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    return run.stdout.split()


def _assert_same(binary: Path, cases: list[dict]) -> None:
    rows = python_results(cases, workers=1)
    bad = compare(cases, rows, cpp_results(binary, cases))
    assert not bad, f"{len(bad)} of {len(cases)} searches differ, first: {bad[0]}"


@pytest.mark.parametrize("category", SELECTIVE_COUNTS)
def test_selective_search_matches_python(check_binary, category):
    cases = [c for c in generate(scale=SAMPLE_SCALE, max_depth=5) if c["category"] == category]
    assert cases
    _assert_same(check_binary, cases)


@pytest.mark.parametrize("category", OFF_COUNTS)
def test_selective_off_matches_python_without_the_switch(check_binary, category):
    cases = [c for c in generate(scale=SAMPLE_SCALE, selective=False, max_depth=5)
             if c["category"] == category]
    assert cases
    _assert_same(check_binary, cases)


def test_sample_covers_the_hard_cases():
    """The sample is not accidentally easy: it has checks, mates and stopped budgets."""
    cases = generate(scale=SAMPLE_SCALE, max_depth=5)
    rows = python_results(cases, workers=1)
    assert sum(abs(row[1]) > 29_000 for row in rows) >= 3, "mate scores"
    assert sum(chess.Board(c["fen"]).is_check() for c in cases if not c["moves"]) >= 8, "roots in check"
    assert sum(bool(c["nodes"]) and row[3] >= c["nodes"] for c, row in zip(cases, rows)) >= 8, "budget stops"
    assert len(cases) >= 70


def test_review_position_stalemate_before_null_move(check_binary):
    """From the review of #49: a stalemated side must score 0, not pass and beat beta.

    White is stalemated in REVIEW_FEN, so the root itself has no move. One move
    earlier, Black's Ke1-f1 reaches it with plenty of depth left, so the null-move
    test would see it as an interior node.
    """
    board = chess.Board(REVIEW_FEN)
    assert board.is_stalemate()
    assert _search(check_binary, "--selective", "--depth", "4", "--fen", REVIEW_FEN) == ["0000", "0", "0", "0"]

    parent = chess.Board(REVIEW_PARENT)
    assert chess.Move.from_uci("e1f1") in parent.legal_moves
    parent.push_uci("e1f1")
    assert parent.is_stalemate()
    cases = [
        {"category": "review", "selective": True, "fen": REVIEW_PARENT, "moves": [],
         "depth": depth, "nodes": 0, "evaluator": "classic"}
        for depth in range(3, 8)
    ] + [
        {"category": "review", "selective": True, "fen": REVIEW_PARENT, "moves": [],
         "depth": 0, "nodes": nodes, "evaluator": "classic"}
        for nodes in (500, 5000, 50_000)
    ]
    _assert_same(check_binary, cases)


def test_selective_off_is_the_default_search(check_binary, tmp_path):
    """The existing four-argument search is unchanged: the UCI program (which still
    calls it) and the check program with selective off give the same answers."""
    build = subprocess.run(["sh", "core/build.sh", str(tmp_path / "core")], cwd=REPO_ROOT,
                           capture_output=True, text=True, timeout=300)
    assert build.returncode == 0, build.stdout + build.stderr
    cases = [c for c in generate(scale=0.02, selective=False, max_depth=4) if c["evaluator"] == "classic"]
    commands = []
    for case in cases:
        position = f"fen {case['fen']}" + (" moves " + " ".join(case["moves"]) if case["moves"] else "")
        limit = (f"depth {case['depth']} " if case["depth"] else "") + (f"nodes {case['nodes']}" if case["nodes"] else "")
        commands += [f"position {position}", f"go {limit}"]
    run = subprocess.run([str(tmp_path / "core")], input="\n".join([*commands, "quit", ""]),
                         capture_output=True, text=True, timeout=300)
    assert run.returncode == 0, run.stderr
    uci = [line for line in run.stdout.splitlines() if line.startswith(("info", "bestmove"))]
    expected = cpp_results(check_binary, cases)
    assert len(uci) == 2 * len(cases) and len(expected) == len(cases)
    for i, row in enumerate(expected):
        info, best = uci[2 * i].split(), uci[2 * i + 1].split()
        assert best[1] == row[0]
        assert int(info[info.index("depth") + 1]) == row[2]
        assert int(info[info.index("nodes") + 1]) == row[3]


def test_search_check_reports_bad_input(check_binary):
    for args in (["--depth", "3", "--fen", "not a fen"],
                 ["--fen", chess.STARTING_FEN],
                 ["--depth", "2", "--fen", chess.STARTING_FEN, "--moves", "e2e5"],
                 ["--depth", "2", "--evaluator", "nope", "--fen", chess.STARTING_FEN]):
        run = subprocess.run([str(check_binary), *args], capture_output=True, text=True, timeout=30)
        assert run.returncode != 0 and run.stdout == "" and run.stderr.startswith("search_check:")

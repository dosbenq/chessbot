"""Static exchange evaluation (core/see.hpp) against exhaustive exchange search.

The reference plays every capture on the target square by any piece in any order, either
side free to stop, the first capture forced, every promotion tried, with python-chess's
move generator. Two references: pseudo-legal moves (the model see.hpp implements: x-rays
yes, pins no) must agree except where the fixed recapture order matters (rare); legal moves (pins, checks) give the disagreement
rate that the simplification costs. Tests skip when no C++ compiler is present.
"""

from __future__ import annotations

import os
import shutil

import pytest

from scripts.run_core_search_stage import build_tool, run_tool, see_report

POSITIONS = 20_000
MAX_PSEUDO_LEGAL_DISAGREEMENT_RATE = 0.002
MAX_LEGAL_DISAGREEMENT_RATE = 0.01


@pytest.fixture(scope="session")
def tool(tmp_path_factory):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    return build_tool(tmp_path_factory.mktemp("qs") / "qs-check")


def _see(tool, fen: str) -> dict[str, int]:
    (line,) = run_tool(tool, ["--see"], [fen])
    return {f.split(":")[0]: int(f.split(":")[1]) for f in line.split("\t")[1:]}


@pytest.mark.parametrize(
    "fen, move, value",
    [
        # Nxc6 bxc6: knight for knight.
        ("r1bq1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/R3KB1R w KQ - 3 9", "d4c6", 0),
        # An undefended pawn.
        ("1k1r4/1pp4p/p7/4p3/8/P5P1/1PP4P/2K1R3 w - - 0 1", "e1e5", 100),
        # Queen takes a pawn that is defended by a pawn.
        ("4k3/8/3p4/4p3/8/8/4Q3/4K3 w - - 0 1", "e2e5", -800),
        # X-ray: the second rook is behind the first, nothing recaptures.
        ("3r2k1/8/8/8/8/8/8/R2R2K1 w - - 0 1", "d1d8", 500),
        # En passant takes an undefended pawn that is not on the target square.
        ("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "e5d6", 100),
    ],
)
def test_known_exchanges(tool, fen, move, value):
    assert _see(tool, fen)[move] == value


def test_matches_exhaustive_exchange_search(tool):
    report = see_report(tool, POSITIONS, workers=2)
    assert report["positions"] == POSITIONS and report["captures"] > POSITIONS
    # The model it implements (x-rays, en passant, promotions): it differs from the exhaustive
    # search only where the choice among equal-valued recapturers decides an x-ray.
    assert report["pseudo_legal_disagreement_rate"] < MAX_PSEUDO_LEGAL_DISAGREEMENT_RATE
    # Pins and checks are the simplification: rare, and reported.
    assert report["legal_disagreement_rate"] < MAX_LEGAL_DISAGREEMENT_RATE

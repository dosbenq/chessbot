"""Endgame scale factor in the compiled core: option ``EndgameScale`` (core/endgame_scale.hpp).

* The scale function itself, through a small driver compiled against core/board.cpp: the rules on hand-made
  positions, including the draws found by the evaluation probe against a stronger engine (king and rook pawn
  against a king in front, wrong-coloured bishop, lone bishop against a pawn).
* The UCI option: listed, off by default, ``false`` is the default, and with it on the search scores those
  draws as draws with the classic evaluation.

The bit-for-bit check that the search is unchanged with the option off is the frozen digests of
tests/test_core_pvs.py and the other core tests, which run with every new option at its default.
Tests skip when no C++ compiler is present."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

DRIVER = r"""
#include "endgame_scale.hpp"
#include <iostream>
#include <string>
int main() {
    std::string line;
    while (std::getline(std::cin, line)) {
        const auto bar = line.rfind('|');
        const core::Board b = core::Board::from_fen(line.substr(0, bar));
        std::cout << core::endgame_scale(b, std::stoi(line.substr(bar + 1))) << '\n';
    }
}
"""

# The probe's examples: dead draws our network scores as big wins (side to move's view).
DRAWS = [
    "8/8/7k/8/6KP/8/8/8 w - - 0 1",        # king and rook pawn, defending king in front
    "7k/8/6K1/7P/8/8/2B5/8 w - - 0 1",     # wrong-coloured bishop, defending king in the corner
    "8/8/4K3/8/8/k7/Pb6/8 b - - 0 1",      # lone bishop against a pawn: the bishop cannot win
]


def _compiler() -> str:
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable (set CXX to select one)")
    return compiler


@pytest.fixture(scope="module")
def driver(tmp_path_factory):
    compiler = _compiler()
    folder = tmp_path_factory.mktemp("endgame-scale")
    source = folder / "driver.cpp"
    source.write_text(DRIVER)
    binary = folder / "driver"
    build = subprocess.run([compiler, "-std=c++17", "-O1", "-Wall", "-Wextra", "-Werror", f"-I{ROOT / 'core'}",
                            str(source), str(ROOT / "core" / "board.cpp"), "-o", str(binary)],
                           capture_output=True, text=True, timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


@pytest.fixture(scope="module")
def uci_binary(tmp_path_factory):
    _compiler()
    binary = tmp_path_factory.mktemp("endgame-scale-uci") / "chessbot-core"
    build = subprocess.run(["sh", "core/build.sh", str(binary)], cwd=ROOT, capture_output=True, text=True,
                           timeout=600)
    assert build.returncode == 0, build.stderr
    return binary


def scale(driver, cases: list[tuple[str, int]]) -> list[int]:
    done = subprocess.run([str(driver)], input="".join(f"{fen}|{score}\n" for fen, score in cases),
                          capture_output=True, text=True, timeout=60, check=True)
    return [int(x) for x in done.stdout.split()]


@pytest.mark.parametrize("fen,score,expected", [
    # The probe's examples, with roughly the scores our network gives them.
    ("8/8/7k/8/6KP/8/8/8 w - - 0 1", 470, 0),
    ("5k2/8/6K1/8/7P/8/8/8 w - - 0 1", 470, 470 * 8 // 64),  # defending king next to the corner
    ("7k/8/6K1/7P/8/8/2B5/8 w - - 0 1", 920, 0),
    ("8/8/4K3/8/8/k7/Pb6/8 b - - 0 1", 490, 0),
    # The same from the other side: the score favours the pawn side, which has one pawn against a piece.
    ("8/8/4K3/8/8/k7/Pb6/8 b - - 0 1", -490, -367),  # 48/64, truncated towards 0
    # Right-coloured bishop: no scaling.
    ("7k/8/6K1/7P/8/8/3B4/8 w - - 0 1", 920, 920),
    # Rook pawn, defending king far away and behind: no scaling.
    ("8/8/8/7P/8/8/8/k5K1 w - - 0 1", 300, 300),
    # Lone king and minor pieces without pawns.
    ("4k3/8/8/8/8/8/8/4KN2 w - - 0 1", 300, 0),
    ("4k3/8/8/8/8/8/8/1N2K1N1 w - - 0 1", 300, 0),
    ("4k3/8/8/8/8/8/p7/1N2K1N1 w - - 0 1", 320, 320 * 12 // 64),
    # No pawns, small material edge: rook against a minor, rook and minor against a rook.
    ("4k3/8/8/2b5/8/8/8/R3K3 w - - 0 1", 200, 200 * 4 // 64),
    ("4k3/8/8/8/8/8/r7/R3K1N1 w - - 0 1", 300, 300 * 14 // 64),
    # Winning material without pawns is left alone: king and rook, bishop and knight, queen against rook.
    ("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", 900, 900),
    ("4k3/8/8/8/8/8/8/2B1K1N1 w - - 0 1", 900, 900),
    ("4k3/8/8/8/8/8/r7/3QK3 w - - 0 1", 600, 600),
    # Opposite-coloured bishops with pawns: half.
    ("4k3/5p2/8/2b5/8/3B4/1P3P2/4K3 w - - 0 1", 100, 50),
    # Same-coloured bishops: no scaling.
    ("4k3/5p2/8/2b5/8/2B5/1P3P2/4K3 w - - 0 1", 100, 100),
    # A middlegame position is untouched with a fresh halfmove clock ...
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", 250, 250 * 198 // 200),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3", 250, 250),
    # ... and pulled towards 0 as the clock rises (capped at 100 halfmoves: half).
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 60 30", -250, -250 * 140 // 200),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 100 60", 250, 125),
])
def test_scale_rules(driver, fen, score, expected):
    assert scale(driver, [(fen, score)]) == [expected]


def test_scale_never_grows_and_keeps_the_sign(driver):
    cases = [(fen, s) for fen in DRAWS + ["4k3/5p2/8/2b5/8/3B4/1P3P2/4K3 w - - 77 1"] for s in (-700, -3, 0, 5, 700)]
    for (_, s), got in zip(cases, scale(driver, cases)):
        assert abs(got) <= abs(s) and (got == 0 or (got > 0) == (s > 0))


def _talk(binary, *commands) -> list[str]:
    done = subprocess.run([str(binary)], input="\n".join([*commands, "quit"]) + "\n", capture_output=True,
                          text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    return done.stdout.splitlines()


def _score(lines: list[str]) -> int:
    info = [line.split() for line in lines if line.startswith("info") and " score cp " in line]
    words = info[-1]
    return int(words[words.index("cp") + 1])


def test_uci_option_is_listed_off_and_false_is_the_default(uci_binary):
    assert "option name EndgameScale type check default false" in _talk(uci_binary, "uci")
    fen = "8/5pk1/6p1/3B3p/7P/5PP1/1b4K1/8 w - - 0 50"
    go = ["setoption name Selective value true", f"position fen {fen}", "go depth 7"]
    default = _talk(uci_binary, *go)
    assert default == _talk(uci_binary, "setoption name EndgameScale value false", *go)


@pytest.mark.parametrize("fen", DRAWS)
def test_search_scores_the_probe_draws_as_draws(uci_binary, fen):
    go = ["setoption name Selective value true", f"position fen {fen}", "go nodes 50000"]
    on = _score(_talk(uci_binary, "setoption name EndgameScale value true", *go))
    assert abs(on) <= 30

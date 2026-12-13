"""The compile-time quiet-mate probe is limited to leaves after check evasions."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import chess
import pytest


ROOT = Path(__file__).resolve().parents[1]
TACTIC = "rn2k3/ppp2p1p/7B/2bP1b2/4pP1q/1P4r1/P1PP2PP/RN1QKB1R w KQq - 0 10"
AFTER_CHECK = "rn2k3/ppp2p1p/7B/2bP1b2/4pP2/1P4q1/P1PP2P1/RN1QKB1R w KQq - 0 11"
FALSE_CHECK = "rn2k3/ppp2p1p/7B/3P4/4pP2/1P4q1/P1PP2P1/RN1QKB1R w KQq - 0 11"


@pytest.fixture(scope="module")
def binaries(tmp_path_factory):
    compiler = os.environ.get("CXX") or "c++"
    if shutil.which(compiler) is None:
        pytest.skip(f"C++ compiler {compiler!r} is unavailable")
    output = tmp_path_factory.mktemp("quiet-mate")
    binaries = {}
    for name, flags in (("off", ""), ("on", "-DCORE_QUIET_MATE")):
        path = output / name
        env = {**os.environ, "CORE_EXTRA_FLAGS": flags}
        build = subprocess.run(["sh", "core/build.sh", str(path)], cwd=ROOT, env=env,
                               capture_output=True, text=True, timeout=180)
        assert build.returncode == 0, build.stdout + build.stderr
        binaries[name] = path
    return binaries


def search(binary: Path, fen: str, *, moves: str = "", depth: int = 0,
           nodes: int = 0, selective: bool = True) -> tuple[str, str, int, int, int]:
    position = "position fen " + fen + (" moves " + moves if moves else "")
    limit = "go " + (f"depth {depth}" if depth else f"nodes {nodes}")
    commands = [f"setoption name Selective value {'true' if selective else 'false'}",
                position, limit, "quit", ""]
    run = subprocess.run([str(binary)], input="\n".join(commands), capture_output=True,
                         text=True, timeout=30)
    assert run.returncode == 0, run.stderr
    info = next(line.split() for line in run.stdout.splitlines() if line.startswith("info depth"))
    best = next(line.split()[1] for line in run.stdout.splitlines() if line.startswith("bestmove"))
    return (best, info[info.index("score") + 1], int(info[info.index("score") + 2]),
            int(info[info.index("depth") + 1]), int(info[info.index("nodes") + 1]))


def test_quiescence_evasion_finds_quiet_mate_in_two(binaries):
    board = chess.Board(TACTIC)
    board.push_uci("h2g3")
    assert board.is_legal(chess.Move.from_uci("h4g3"))
    board.push_uci("h4g3")
    assert board.is_check() and [m.uci() for m in board.legal_moves] == ["e1e2"]
    board.push_uci("e1e2")
    mating = chess.Move.from_uci("g3f2")
    assert mating in board.legal_moves and not board.is_capture(mating)
    board.push(mating)
    assert board.is_checkmate()

    on = search(binaries["on"], TACTIC, moves="h2g3", depth=1)
    off = search(binaries["off"], TACTIC, moves="h2g3", depth=1)
    assert on[:4] == ("h4g3", "mate", 2, 1)
    assert off[1] == "cp"


def test_regular_search_evasion_finds_quiet_mate_in_one(binaries):
    assert search(binaries["on"], AFTER_CHECK, depth=1) == ("e1e2", "mate", -1, 1, 2)
    assert search(binaries["off"], AFTER_CHECK, depth=1)[1] == "cp"


def test_checking_move_with_capture_reply_is_not_mate(binaries):
    board = chess.Board(FALSE_CHECK)
    assert board.is_check() and [m.uci() for m in board.legal_moves] == ["e1e2"]
    board.push_uci("e1e2")
    check = chess.Move.from_uci("g3f2")
    assert check in board.legal_moves and not board.is_capture(check) and board.gives_check(check)
    board.push(check)
    assert not board.is_checkmate()
    assert chess.Move.from_uci("e2f2") in board.legal_moves
    assert board.is_capture(chess.Move.from_uci("e2f2"))
    result = search(binaries["on"], FALSE_CHECK, depth=1)
    assert result[1] == "cp" and abs(result[2]) < 29_872


def test_fifty_move_draw_and_mating_move_at_limit(binaries):
    nearly_drawn = AFTER_CHECK.replace(" - 0 11", " - 98 11")
    drawn_after_evasion = AFTER_CHECK.replace(" - 0 11", " - 99 11")
    assert search(binaries["on"], nearly_drawn, depth=1)[:4] == ("e1e2", "mate", -1, 1)
    assert search(binaries["on"], drawn_after_evasion, depth=1)[:4] == ("e1e2", "cp", 0, 1)


@pytest.mark.parametrize("selective", [False, True])
def test_no_trigger_position_has_off_on_parity(binaries, selective):
    start = chess.STARTING_FEN
    assert search(binaries["off"], start, depth=3, selective=selective) == search(
        binaries["on"], start, depth=3, selective=selective)


def test_node_budget_is_charged_and_move_is_legal(binaries):
    first = search(binaries["on"], TACTIC, nodes=100)
    assert first[3] == 1 and first[4] >= 100  # first pass always completes
    bounded = search(binaries["on"], TACTIC, nodes=20_000)
    assert bounded[3] == 3 and bounded[4] == 20_000
    for result in (first, bounded):
        assert chess.Move.from_uci(result[0]) in chess.Board(TACTIC).legal_moves

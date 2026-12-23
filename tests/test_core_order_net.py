"""``OrderFile``: the compiled core's move-ordering network (core/order_net.hpp), off by default."""

from __future__ import annotations

import numpy as np
import pytest

from tests.test_core_clock import core_binary  # noqa: F401  (fixture)
from tests.test_core_keep_hash import BASE, lines
from tests.test_core_smp import answers, assert_legal, positions
from tests.test_core_uci import run_core

SIZE = 768 * 32 + 32 + 128 * 32 + 128
START = ["position startpos", "go depth 6"]


def write(path, values):
    path.write_bytes(np.asarray(values, dtype="<f4").tobytes())
    return f"setoption name OrderFile value {path}"


def test_a_zero_network_and_an_emptied_option_change_nothing(core_binary, tmp_path):
    zero = write(tmp_path / "zero.bin", np.zeros(SIZE))
    plain = lines(core_binary, [*BASE, *START])
    assert lines(core_binary, [*BASE, zero, *START]) == plain
    loud = write(tmp_path / "random.bin", np.random.default_rng(1).normal(0, 1, SIZE))
    assert lines(core_binary, [*BASE, loud, *START]) != plain
    assert lines(core_binary, [*BASE, loud, "setoption name OrderFile value <empty>", *START]) == plain


@pytest.mark.parametrize("bad", [np.zeros(SIZE - 1), np.zeros(SIZE + 1), np.full(SIZE, np.nan)])
def test_a_bad_file_is_refused(core_binary, tmp_path, bad):
    out = run_core(core_binary, [write(tmp_path / "bad.bin", bad), "isready"])
    assert any("error" in line for line in out) and "readyok" in out


def test_the_bias_of_a_target_square_puts_its_moves_first(core_binary, tmp_path):
    # Depth 1 without any capture or history: every move is searched, so the node count is the same, and with equal
    # scores the first move in the order wins. A bare king each side and equal scores make the order visible.
    values = np.zeros(SIZE)
    bias = 768 * 32 + 32 + 128 * 32
    fen = "position fen 4k3/8/8/8/8/8/8/4K3 {} - - 0 1"
    for turn, square, move in (("w", "f2", "e1f2"), ("w", "d1", "e1d1"), ("b", "d7", "e8d7")):
        target = (ord(square[0]) - 97) + 8 * (int(square[1]) - 1)
        chosen = values.copy()
        chosen[bias + 64 + (target ^ (0 if turn == "w" else 56))] = 5
        option = write(tmp_path / f"{turn}{square}.bin", chosen)
        # Two bare kings are a draw after every move: all scores are 0.
        assert lines(core_binary, [option, fen.format(turn), "go depth 1"])[-1] == f"bestmove {move}"


def test_a_random_network_answers_legal_moves(core_binary, tmp_path):
    option = write(tmp_path / "random.bin", np.random.default_rng(2).normal(0, 3, SIZE))
    boards = positions(40, seed=41)
    assert_legal(boards, answers(core_binary, [*BASE, option, "isready"], boards, "go nodes 4000"))

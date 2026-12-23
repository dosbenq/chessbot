"""``KeepHash`` ("Lichess mode", AGENTS.md) and ``DeepPrune``: two options of the compiled core, off by default.

* ``KeepHash`` keeps the fixed table from one search to the next. The first search of a game, and any search after
  ``ucinewgame`` or a ``setoption``, is exactly the search without the option; a later one is not.
* ``DeepPrune`` widens the shallow pruning rules: fewer nodes for the same depth, mates in one still found.
"""

from __future__ import annotations

import chess
import pytest

from tests.test_core_clock import core_binary  # noqa: F401  (fixture)
from tests.test_core_smp import answers, assert_legal, positions, setup_commands
from tests.test_core_uci import run_core

BASE = [f"setoption name {name} value true" for name in
        ("Selective", "QsSee", "Rfp", "Futility", "LmrLog", "NullDynamic", "Pvs", "SeeOrder", "Aspiration", "Iir")]
BASE.append("setoption name Hash value 8")
KEEP = "setoption name KeepHash value true"
FIRST = ["position startpos moves e2e4 c7c5", "go depth 8"]
NEXT = ["position startpos moves e2e4 c7c5 g1f3 d7d6", "go depth 8"]


def lines(binary, commands):
    return [x for x in run_core(binary, commands) if x.startswith(("info depth", "bestmove"))]


def test_both_options_are_listed_and_off(core_binary):
    out = run_core(core_binary, ["uci"])
    assert "option name KeepHash type check default false" in out
    assert "option name DeepPrune type check default false" in out


def test_keep_hash_changes_only_the_searches_after_the_first(core_binary):
    plain = lines(core_binary, [*BASE, *FIRST, *NEXT])
    kept = lines(core_binary, [*BASE, KEEP, *FIRST, *NEXT])
    assert kept[:2] == plain[:2]
    assert kept[2] != plain[2]  # the second search started from the first one's table


@pytest.mark.parametrize("reset", [["ucinewgame"], ["setoption name Rfp value true"],
                                   ["setoption name Hash value 4", "setoption name Hash value 8"]])
def test_a_new_game_or_an_option_empties_the_kept_table(core_binary, reset):
    fresh = lines(core_binary, [*BASE, *NEXT])
    assert lines(core_binary, [*BASE, KEEP, *FIRST, *reset, *NEXT])[2:] == fresh


def test_keep_hash_without_a_fixed_table_does_nothing(core_binary):
    script = ["setoption name Selective value true", *FIRST, *NEXT]
    assert lines(core_binary, script) == lines(core_binary, [KEEP, *script])


def test_a_small_kept_table_stays_useful_over_a_long_run(core_binary):
    # 90 searches share a 1 MB table, so it is full and the generation counter wraps (64). Every answer is legal.
    boards = positions(90, seed=31)
    commands = [*BASE, "setoption name Hash value 1", KEEP, "setoption name DeepPrune value true", "isready"]
    assert_legal(boards, answers(core_binary, commands, boards, "go nodes 8000"))


def test_keep_hash_with_threads_answers_legal_moves(core_binary):
    boards = positions(40, seed=32)
    commands = [*setup_commands(4), KEEP, "setoption name DeepPrune value true", "isready"]
    assert_legal(boards, answers(core_binary, commands, boards, "go nodes 4000"))


def test_deep_prune_searches_fewer_nodes_and_still_mates(core_binary):
    def total(extra):
        script = [*BASE, *extra]
        for board in positions(8, seed=33):
            script += [f"position fen {board.fen()}", "go depth 9"]
        return sum(int(x.split(" nodes ")[1].split()[0]) for x in lines(core_binary, script) if x.startswith("info"))

    deep = "setoption name DeepPrune value true"
    assert total([deep]) < total([])
    board = chess.Board("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1")
    assert lines(core_binary, [*BASE, deep, f"position fen {board.fen()}", "go depth 6"])[-1] == "bestmove d1d8"

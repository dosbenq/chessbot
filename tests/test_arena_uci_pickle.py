"""``UciPlayer`` survives pickling, before and after a move (issue #63).

The arena builds players in worker processes and the conformance suite pickles
them. A pickled player carries the configuration only; it starts its own engine
process on first use and never shares the original's process. Everything runs
against the fake UCI engine of ``test_arena_uci``.
"""

from __future__ import annotations

import pickle

import chess
import chess.engine
from test_arena_uci import Fake, _alive, kill_leftover_fake_engines  # noqa: F401  (autouse fixture: kills leftovers)

from chessbot.arena.references import UciPlayer

START = chess.Board()
FIRST = chess.Move.from_uci("a2a3")  # the fake engine plays the lowest UCI string


def make(fake: Fake) -> UciPlayer:
    return UciPlayer(
        fake.command, {"Threads": 1}, chess.engine.Limit(depth=2), name="pickled-fake", startup_timeout=17.0
    )


CONFIG_ATTRIBUTES = {"argv", "options", "limit", "name", "startup_timeout"}


def config(player: UciPlayer):
    return (player.argv, player.options, player.limit, player.name, player.startup_timeout)


def test_pickle_before_a_move_keeps_configuration_and_starts_lazily(tmp_path):
    fake = Fake(tmp_path)
    player = make(fake)
    assert set(player.__getstate__()) == CONFIG_ATTRIBUTES  # configuration only, no handles
    copy = pickle.loads(pickle.dumps(player))
    assert config(copy) == config(player)
    assert copy._engine is None
    assert fake.pids() == []  # neither object has started a process
    try:
        assert copy.choose_move(START) == FIRST
        assert len(fake.pids()) == 1
    finally:
        copy.close()


def test_pickle_after_a_move_drops_the_process(tmp_path):
    fake = Fake(tmp_path)
    player = make(fake)
    try:
        player.choose_move(START)
        assert len(fake.pids()) == 1
        assert set(player.__getstate__()) == CONFIG_ATTRIBUTES  # no engine, finalizer or token
        copy = pickle.loads(pickle.dumps(player))  # used to raise AttributeError
        assert config(copy) == config(player)
        assert copy._engine is None
        assert len(fake.pids()) == 1  # restoring started nothing
        assert player._engine is not None
        try:
            assert copy.choose_move(START) == FIRST
            assert len(fake.pids()) == 2  # the copy owns a separate process
        finally:
            copy.close()
    finally:
        player.close()


def test_original_keeps_playing_after_the_copy_is_closed(tmp_path):
    fake = Fake(tmp_path)
    player = make(fake)
    try:
        player.choose_move(START)
        original_pid = fake.pids()[0]
        copy = pickle.loads(pickle.dumps(player))
        copy.choose_move(START)
        copy.close()
        assert _alive(original_pid)
        assert player.choose_move(START) == FIRST
        assert len(fake.pids()) == 2  # the original was not restarted
    finally:
        player.close()


def test_copy_keeps_playing_after_the_original_is_closed(tmp_path):
    fake = Fake(tmp_path)
    player = make(fake)
    copy = None
    try:
        player.choose_move(START)
        copy = pickle.loads(pickle.dumps(player))
        copy.choose_move(START)
        _, copy_pid = fake.pids()
        player.close()
        assert _alive(copy_pid)
        assert copy.choose_move(START) == FIRST
        assert len(fake.pids()) == 2
    finally:
        player.close()
        if copy is not None:
            copy.close()
    assert fake.survivors() == []


def test_pickling_leaves_the_original_untouched(tmp_path):
    fake = Fake(tmp_path)
    player = make(fake)
    try:
        player.choose_move(START)
        engine, token = player._engine, player._game_token
        pickle.dumps(player)
        assert player._engine is engine
        assert player._game_token is token
    finally:
        player.close()


def test_a_dropped_player_does_not_leave_its_engine_running(tmp_path):
    """The conformance harness builds players it never closes; their engines must
    not outlive them (a live engine thread blocks interpreter exit)."""
    import gc

    fake = Fake(tmp_path)
    player = make(fake)
    player.choose_move(START)
    (pid,) = fake.pids()
    del player
    gc.collect()
    assert fake.survivors(wait=10.0) == []
    assert not _alive(pid)

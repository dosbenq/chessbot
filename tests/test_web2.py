"""Tests for the second play interface: the game service (no HTTP) and the HTTP and event-stream layer."""

from __future__ import annotations

import http.client
import json
import random
import threading
import time
import urllib.error
import urllib.request

import chess
import pytest

from chessbot.web.game import Preset
from chessbot.web2.server import CLASSIC_PIECES, serve_in_thread
from chessbot.web2.service import GameError, GameService, describe_move, premove_geometry


# ------------------------------------------------------------ test opponents


class Scripted:
    """Plays a fixed list of UCI moves; falls back to the first legal move. Records what it was shown."""

    def __init__(self, moves=(), name="scripted"):
        self.name = name
        self.moves = list(moves)
        self.seen: list[str] = []
        self.new_games = 0

    def new_game(self):
        self.new_games += 1

    def choose_move(self, board):
        self.seen.append(" ".join(m.uci() for m in board.move_stack))
        while self.moves:
            move = chess.Move.from_uci(self.moves.pop(0))
            if move in board.legal_moves:
                return move
        return next(iter(board.legal_moves))


class Gate:
    """Blocks inside choose_move until released, so tests can act while the opponent thinks."""

    def __init__(self, moves=()):
        self.name = "gate"
        self.moves = list(moves)
        self.entered = threading.Event()
        self.release = threading.Event()
        self.seen: list[str] = []
        self.free = False

    def open(self):
        """Answer every later call at once."""
        self.free = True
        self.release.set()

    def new_game(self):
        pass

    def choose_move(self, board):
        self.seen.append(" ".join(m.uci() for m in board.move_stack))
        self.entered.set()
        if not self.free:
            assert self.release.wait(10)
            self.release.clear()
            self.entered.clear()
        while self.moves:
            move = chess.Move.from_uci(self.moves.pop(0))
            if move in board.legal_moves:
                return move
        return next(iter(board.legal_moves))


class Crashing:
    name = "crash"

    def new_game(self):
        pass

    def choose_move(self, board):
        raise RuntimeError("boom")


class Cheating:
    name = "cheat"

    def new_game(self):
        pass

    def choose_move(self, board):
        return chess.Move.from_uci("a1a8")


class Silent:
    """Never answers (until the test lets it go, so the thread ends)."""

    name = "silent"

    def __init__(self):
        self.release = threading.Event()
        self.calls = 0

    def new_game(self):
        pass

    def choose_move(self, board):
        self.calls += 1
        self.release.wait(20)
        return next(iter(board.legal_moves))


def service_for(*players, timeout=30.0) -> GameService:
    presets = [Preset(f"p{i}", f"Opponent {i}", f"p{i}", player) for i, player in enumerate(players)]
    return GameService(presets, answer_timeout=timeout, rng=random.Random(1))


def wait_until(predicate, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def ucis(state):
    return [m["uci"] for m in state["game"]["history"]]


# ------------------------------------------------------------ legal-move payload


def test_payload_describes_every_legal_move_like_python_chess():
    service = service_for(Scripted())
    state = service.new_game("white", "p0")
    legal = state["game"]["legal"]
    board = chess.Board()
    assert sorted(m["uci"] for m in legal) == sorted(m.uci() for m in board.legal_moves)
    for entry in legal:
        move = chess.Move.from_uci(entry["uci"])
        assert entry["san"] == board.san(move)
        after = board.copy()
        after.push(move)
        assert entry["fen"] == after.fen()
        assert entry["check"] is False and entry["capture"] is None and entry["rook"] is None


@pytest.mark.parametrize(
    "fen, uci, capture, rook, promotion",
    [
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1", None, ["h1", "f1"], None),
        ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1", None, ["a1", "d1"], None),
        ("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8g8", None, ["h8", "f8"], None),
        ("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3", "e5f6", "f5", None, None),
        ("rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3", "d4e3", "e4", None, None),
        ("1n5k/P7/8/8/8/8/8/7K w - - 0 1", "a7a8n", None, None, "n"),
        ("1n5k/P7/8/8/8/8/8/7K w - - 0 1", "a7b8q", "b8", None, "q"),
    ],
)
def test_special_moves_carry_what_the_page_needs(fen, uci, capture, rook, promotion):
    board = chess.Board(fen)
    entry = describe_move(board, chess.Move.from_uci(uci))
    assert board.fen() == fen  # unchanged
    after = chess.Board(fen)
    after.push_uci(uci)
    assert entry["fen"] == after.fen()
    assert entry["capture"] == capture
    assert entry["rook"] == rook
    assert entry["promotion"] == promotion
    assert entry["check"] == after.is_check()


def test_check_flag_and_promotions_listed_once_per_piece():
    board = chess.Board("7k/P7/8/8/8/8/8/K7 w - - 0 1")
    entries = [describe_move(board, m) for m in board.legal_moves if m.from_square == chess.A7]
    assert sorted(e["promotion"] for e in entries) == ["b", "n", "q", "r"]
    assert {e["uci"]: e["check"] for e in entries}["a7a8q"] is True
    assert {e["uci"]: e["san"] for e in entries}["a7a8q"] == "a8=Q+"


def test_premove_geometry_comes_from_python_chess():
    table = premove_geometry()
    assert set(table) == set("PNBRQKpnbrqk")
    assert sorted(table["N"][chess.G1]) == sorted([chess.E2, chess.F3, chess.H3])
    assert sorted(table["P"][chess.E2]) == sorted([chess.D3, chess.E3, chess.F3, chess.E4])
    assert sorted(table["p"][chess.E7]) == sorted([chess.D6, chess.E6, chess.F6, chess.E5])
    assert chess.G1 in table["K"][chess.E1] and chess.C1 in table["K"][chess.E1]
    assert len(table["Q"][chess.D4]) == 27  # unblocked on an empty board


# ------------------------------------------------------------ a full game


def test_full_short_game_ends_in_checkmate_for_the_opponent():
    bot = Scripted(["e7e5", "d8h4"])
    service = service_for(bot)
    state = service.new_game("white", "p0")
    gid = state["game"]["id"]
    state = service.move(gid, "f2f3", ply=0)
    assert state["game"]["thinking"] and state["game"]["legal"] == []
    assert service.wait_idle(gid)
    state = service.move(gid, "g2g4", ply=2)
    assert service.wait_idle(gid)
    state = service.state(gid)
    assert ucis(state) == ["f2f3", "e7e5", "g2g4", "d8h4"]
    assert [m["san"] for m in state["game"]["history"]] == ["f3", "e5", "g4", "Qh4#"]
    status = state["game"]["status"]
    assert status["over"] and status["result"] == "0-1" and status["winner"] == "bot" and status["reason"] == "checkmate"
    assert state["game"]["check"] == "e1" and state["game"]["last"] == ["d8", "h4"]
    assert state["game"]["can_takeback"] is False
    with pytest.raises(GameError) as err:
        service.move(gid, "a2a3")
    assert err.value.code == "game_over"


def test_human_as_black_waits_for_the_first_opponent_move():
    bot = Scripted(["d2d4"])
    service = service_for(bot)
    gid = service.new_game("black", "p0")["game"]["id"]
    assert service.wait_idle(gid)
    state = service.state(gid)
    assert ucis(state) == ["d2d4"] and state["game"]["your_turn"] and state["game"]["human"] == "black"
    assert bot.new_games == 1


def test_illegal_and_stale_and_promotion_required_moves_are_refused():
    service = service_for(Scripted())
    gid = service.new_game("white", "p0")["game"]["id"]
    for uci, code in [("e2e5", "illegal_move"), ("zz", "bad_request"), ("e2e2", "bad_request"), ("e7e8k", "bad_request")]:
        with pytest.raises(GameError) as err:
            service.move(gid, uci)
        assert err.value.code == code
    with pytest.raises(GameError) as err:
        service.move(gid, "e2e4", ply=3)
    assert err.value.code == "stale_position"

    promo = GameService([Preset("p", "P", "p", Scripted())], rng=random.Random(1))
    gid = promo.new_game("white", "p")["game"]["id"]
    game = promo._games[gid]
    game.board = chess.Board("7k/P7/8/8/8/8/8/K7 w - - 0 1")
    with pytest.raises(GameError) as err:
        promo.move(gid, "a7a8")
    assert err.value.code == "promotion_required"
    state = promo.move(gid, "a7a8n")
    assert state["game"]["history"][-1]["san"].startswith("a8=N")


# ------------------------------------------------------------ pre-moves


def test_engine_move_then_premove_are_applied_in_order():
    gate = Gate(["e7e5", "b8c6"])
    service = service_for(gate)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate.entered.wait(5)
    state = service.premove(gid, "g1f3", ply=1)
    assert state["game"]["premoves"] == ["g1f3"] and state["game"]["thinking"]
    version = state["version"]
    published = []  # every position the service publishes from now on
    bump = service._bump
    service._bump = lambda game: (published.append([m.uci() for m in game.board.move_stack]), bump(game))
    gate.release.set()
    # The opponent is asked again only after both moves are on the board, in order.
    assert wait_until(lambda: len(gate.seen) == 2)
    assert gate.seen == ["e2e4", "e2e4 e7e5 g1f3"]
    state = service.state(gid)
    assert ucis(state)[:3] == ["e2e4", "e7e5", "g1f3"]
    assert state["game"]["notice"]["kind"] == "premove_played" and state["game"]["notice"]["uci"] == "g1f3"
    assert state["game"]["premoves"] == []
    assert state["version"] > version
    # The engine move and the pre-move were published together: no version shows only the engine move.
    assert published[0] == ["e2e4", "e7e5", "g1f3"]
    gate.open()
    assert service.wait_idle(gid)


def test_premove_that_became_illegal_is_cancelled_with_a_notice():
    gate2 = Gate(["e7e5"])
    service = service_for(gate2)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate2.entered.wait(5)
    service.premove(gid, "e4e5", ply=1)  # blocked by the reply ...e5
    gate2.release.set()
    assert service.wait_idle(gid)
    state = service.state(gid)
    assert ucis(state) == ["e2e4", "e7e5"]
    assert state["game"]["notice"] == {"seq": 1, "kind": "premove_cancelled", "uci": "e4e5", "dropped": 1}
    assert state["game"]["your_turn"]


def test_clearing_removes_the_queue():
    gate = Gate(["e7e5"])
    service = service_for(gate)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate.entered.wait(5)
    service.premove(gid, "g1f3", ply=1)
    state = service.premove(gid, None, ply=1)
    assert state["game"]["premoves"] == [] and state["game"]["premove"] is None
    gate.release.set()
    assert service.wait_idle(gid)
    assert ucis(service.state(gid)) == ["e2e4", "e7e5"]


def test_premove_arriving_after_the_engine_answered_is_played_at_once():
    service = service_for(Scripted(["e7e5", "b8c6"]))
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)  # the reply came before the pre-move request
    state = service.premove(gid, "g1f3", ply=1)
    assert ucis(state)[:3] == ["e2e4", "e7e5", "g1f3"]
    assert state["game"]["notice"]["kind"] == "premove_played"
    assert service.wait_idle(gid)
    # ... and one that is illegal by then is reported, not played.
    service2 = service_for(Scripted(["e7e5"]))
    gid = service2.new_game("white", "p0")["game"]["id"]
    service2.move(gid, "e2e4", ply=0)
    assert service2.wait_idle(gid)
    state = service2.premove(gid, "e4e5", ply=1)
    assert ucis(state) == ["e2e4", "e7e5"] and state["game"]["your_turn"]
    assert state["game"]["notice"]["kind"] == "premove_cancelled"


def test_premoves_are_checked_for_geometry_and_ownership():
    gate = Gate(["e7e5"])
    service = service_for(gate)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate.entered.wait(5)
    for uci in ["g1g3", "e7e6", "a1a1", "e1g1x"]:
        with pytest.raises(GameError):
            service.premove(gid, uci, ply=1)
    with pytest.raises(GameError) as err:
        service.premove(gid, "g1f3", ply=0)  # a position that is gone
    assert err.value.code == "stale_position"
    # Through own pieces is allowed: the position will have changed when it is played.
    assert service.premove(gid, "d1h5", ply=1)["game"]["premoves"] == ["d1h5"]
    gate.open()
    assert service.wait_idle(gid)


def test_premove_promotion_defaults_to_a_queen_and_keeps_a_chosen_piece():
    gate = Gate(["h8g8", "g8h8"])
    service = service_for(gate)
    gid = service.new_game("white", "p0")["game"]["id"]
    game = service._games[gid]
    game.board = chess.Board("7k/P7/8/8/8/8/8/K7 w - - 0 1")
    service.move(gid, "a1b1")
    assert gate.entered.wait(5)
    assert service.premove(gid, "a7a8", ply=1)["game"]["premoves"] == ["a7a8q"]
    service.premove(gid, None, ply=1)
    assert service.premove(gid, "a7a8n", ply=1)["game"]["premoves"] == ["a7a8n"]
    gate.release.set()
    assert wait_until(lambda: len(game.board.move_stack) >= 3)
    assert game.board.move_stack[2].uci() == "a7a8n"
    gate.open()
    assert service.wait_idle(gid)


# ------------------------------------------------------------ take back, resign, abandon


class Turnstile:
    """Each call blocks until the test lets exactly one call answer; answers are scripted.

    ``entered`` counts calls that have started, ``go`` lets one call answer.
    """

    def __init__(self, moves):
        self.name = "turnstile"
        self.moves = list(moves)
        self.entered = threading.Semaphore(0)
        self.go = threading.Semaphore(0)

    def new_game(self):
        pass

    def choose_move(self, board):
        self.entered.release()
        assert self.go.acquire(timeout=10)
        return chess.Move.from_uci(self.moves.pop(0))


def watch_late_answers(service):
    """Record every think that has finished (its answer handled or ignored) and every publication."""
    finished, published = [], []
    think, bump = service._think, service._bump

    def tracked_think(*args):
        try:
            think(*args)
        finally:
            finished.append(args[1])

    service._think = tracked_think
    service._bump = lambda game: (published.append((game.id, [m.uci() for m in game.board.move_stack])), bump(game))
    return finished, published


def test_late_answer_after_takeback_is_ignored_even_when_it_would_be_legal():
    # The first think is for 1. e4; its answer ...d7d5 is also legal after the take
    # back and 1. d4, so only the forgotten-think guard keeps it off the board.
    bot = Turnstile(["d7d5", "g8f6"])
    service = service_for(bot)
    finished, published = watch_late_answers(service)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert bot.entered.acquire(timeout=5)  # first think running (for 1. e4)
    state = service.takeback(gid)
    assert ucis(state) == [] and state["game"]["your_turn"]
    state = service.move(gid, "d2d4", ply=0)  # a second think starts (it waits for the first)
    before = state["version"]
    published.clear()
    bot.go.release()  # the stale answer d7d5 arrives
    assert wait_until(lambda: len(finished) >= 1)
    state = service.state(gid)
    assert ucis(state) == ["d2d4"]
    assert state["game"]["fen"] == "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1"
    assert state["game"]["turn"] == "black" and state["game"]["thinking"] and not state["game"]["status"]["over"]
    assert state["version"] == before and published == []  # nothing was pushed for the stale answer
    assert bot.entered.acquire(timeout=5)  # the current think now runs
    bot.go.release()
    assert service.wait_idle(gid)
    assert ucis(service.state(gid)) == ["d2d4", "g8f6"]


def test_late_answer_for_a_replaced_game_is_ignored_even_when_it_would_be_legal():
    bot = Turnstile(["e7e5", "c7c5"])
    service = service_for(bot)
    finished, published = watch_late_answers(service)
    old = service.new_game("white", "p0")["game"]["id"]
    service.move(old, "e2e4", ply=0)
    assert bot.entered.acquire(timeout=5)  # thinking for the old game
    new = service.new_game("white", "p0", replaces=old)["game"]["id"]
    state = service.move(new, "e2e4", ply=0)  # the same position in the new game
    versions = (service.state(old)["version"], state["version"])
    published.clear()
    bot.go.release()  # the old game's answer ...e7e5 arrives: legal in both games
    assert wait_until(lambda: len(finished) >= 1)
    old_state, new_state = service.state(old), service.state(new)
    assert ucis(old_state) == ["e2e4"] and old_state["game"]["status"]["reason"] == "abandoned"
    assert ucis(new_state) == ["e2e4"] and new_state["game"]["thinking"]
    assert (old_state["version"], new_state["version"]) == versions and published == []
    assert bot.entered.acquire(timeout=5)
    bot.go.release()
    assert service.wait_idle(new)
    assert ucis(service.state(new)) == ["e2e4", "c7c5"]
    assert ucis(service.state(old)) == ["e2e4"]


def test_late_answer_after_resign_is_ignored_even_when_it_would_be_legal():
    bot = Turnstile(["e7e5"])
    service = service_for(bot)
    finished, published = watch_late_answers(service)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert bot.entered.acquire(timeout=5)
    state = service.resign(gid)
    before = state["version"]
    published.clear()
    bot.go.release()  # ...e7e5 is legal on the board as it stands
    assert wait_until(lambda: len(finished) >= 1)
    state = service.state(gid)
    assert ucis(state) == ["e2e4"] and state["game"]["turn"] == "black"
    assert state["game"]["status"]["reason"] == "resignation" and not state["game"]["thinking"]
    assert state["version"] == before and published == []


def test_takeback_while_thinking_returns_to_the_players_turn():
    gate = Gate(["e7e5"])
    service = service_for(gate)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate.entered.wait(5)
    state = service.takeback(gid)
    assert ucis(state) == [] and state["game"]["your_turn"] and not state["game"]["thinking"]
    gate.open()
    with pytest.raises(GameError) as err:
        service.takeback(gid)
    assert err.value.code == "nothing_to_take_back"


def test_takeback_after_a_full_move_removes_both_plies():
    service = service_for(Scripted(["e7e5", "g8f6"]))
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    service.move(gid, "g1f3", ply=2)
    assert service.wait_idle(gid)
    state = service.takeback(gid)
    assert ucis(state) == ["e2e4", "e7e5"] and state["game"]["your_turn"]


def test_resign_after_moving_is_a_loss_and_before_moving_is_abandoned():
    service = service_for(Scripted(["e7e5"]))
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    status = service.resign(gid)["game"]["status"]
    assert status["over"] and status["result"] == "0-1" and status["winner"] == "bot" and status["reason"] == "resignation"
    with pytest.raises(GameError):
        service.resign(gid)

    gid = service.new_game("white", "p0")["game"]["id"]
    status = service.resign(gid)["game"]["status"]
    assert status["reason"] == "abandoned" and status["winner"] is None and status["result"] == "*"
    assert "abandoned" in status["text"]


def test_a_new_game_abandons_the_one_it_replaces():
    service = service_for(Scripted(["e7e5"]))
    old = service.new_game("white", "p0")["game"]["id"]
    service.move(old, "e2e4", ply=0)
    assert service.wait_idle(old)
    new = service.new_game("black", "p0", replaces=old)["game"]["id"]
    assert new != old
    status = service.state(old)["game"]["status"]
    assert status["reason"] == "abandoned" and status["winner"] is None and "new game" in status["text"]


# ------------------------------------------------------------ opponents that fail


def test_opponent_error_stops_the_game_and_take_back_recovers():
    service = service_for(Crashing())
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    state = service.state(gid)
    status = state["game"]["status"]
    assert status["over"] and status["reason"] == "opponent_error" and status["winner"] is None
    assert "boom" in status["text"] and "take back" in status["text"]
    assert state["game"]["can_takeback"]
    state = service.takeback(gid)
    assert not state["game"]["status"]["over"] and state["game"]["your_turn"]


def test_opponent_illegal_move_is_reported():
    service = service_for(Cheating())
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    status = service.state(gid)["game"]["status"]
    assert status["reason"] == "opponent_illegal" and "illegal" in status["text"]


def test_opponent_that_never_answers_is_stopped_by_the_watchdog():
    silent = Silent()
    service = service_for(silent, Scripted(["e7e5"]), timeout=1.0)
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert wait_until(lambda: service.state(gid)["game"]["status"]["over"], 5)
    state = service.state(gid)
    status = state["game"]["status"]
    assert status["reason"] == "opponent_timeout" and "did not answer" in status["text"]
    assert not state["game"]["thinking"] and state["game"]["can_takeback"]
    # A second game on the stuck opponent also ends with a message instead of hanging.
    second = service.new_game("white", "p0")["game"]["id"]
    service.move(second, "d2d4", ply=0)
    assert wait_until(lambda: service.state(second)["game"]["status"]["over"], 5)
    assert service.state(second)["game"]["status"]["reason"] == "opponent_timeout"
    # Other opponents are not affected.
    other = service.new_game("white", "p1")["game"]["id"]
    service.move(other, "e2e4", ply=0)
    assert service.wait_idle(other)
    assert ucis(service.state(other)) == ["e2e4", "e7e5"]
    silent.release.set()  # the abandoned call finally returns; its move is ignored
    time.sleep(0.1)
    assert ucis(service.state(gid)) == ["e2e4"]


# ------------------------------------------------------------ concurrent games


def test_concurrent_games_are_independent():
    service = service_for(Scripted(), Scripted())
    games = [service.new_game("white", f"p{i % 2}")["game"]["id"] for i in range(6)]
    errors = []

    def play(gid, first):
        try:
            service.move(gid, first, ply=0)
            assert service.wait_idle(gid)
        except Exception as exc:  # pragma: no cover - reported below
            errors.append(exc)

    openings = ["e2e4", "d2d4", "c2c4", "g1f3", "b2b3", "f2f4"]
    threads = [threading.Thread(target=play, args=(g, m)) for g, m in zip(games, openings)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)
    assert not errors
    for gid, first in zip(games, openings):
        state = service.state(gid)
        assert ucis(state)[0] == first and len(ucis(state)) == 2 and state["game"]["your_turn"]
    assert len({service.state(g)["version"] for g in games}) == len(games)


def test_unknown_game_is_reported():
    service = service_for(Scripted())
    with pytest.raises(GameError) as err:
        service.state("nope")
    assert err.value.code == "no_game" and err.value.status == 404


# ------------------------------------------------------------ HTTP and the event stream


@pytest.fixture
def server():
    gate = Gate(["e7e5", "g8f6", "b8c6"])
    service = service_for(gate, Scripted())
    srv, _ = serve_in_thread(service)
    yield srv, service, gate
    gate.open()
    srv.shutdown()
    srv.server_close()


def call(srv, method, path, body=None, headers=None):
    port = srv.server_address[1]
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as err:
        return err.code, err.read(), dict(err.headers)


def read_events(port, gid, count, timeout=10.0):
    """Open the event stream and collect ``count`` state events."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    conn.request("GET", f"/api/games/{gid}/events")
    response = conn.getresponse()
    assert response.status == 200 and response.getheader("Content-Type").startswith("text/event-stream")
    events = []
    buffer = b""
    while len(events) < count:
        chunk = response.fp.readline()
        if not chunk:
            break
        buffer += chunk
        if chunk == b"\n":
            fields = dict(line.split(": ", 1) for line in buffer.decode().splitlines() if ": " in line)
            if fields.get("event") == "state":
                events.append((int(fields["id"]), json.loads(fields["data"])))
            buffer = b""
    conn.close()
    return events


def test_http_game_with_event_stream_push(server):
    srv, service, gate = server
    status, body, _ = call(srv, "GET", "/api/config")
    config = json.loads(body)
    assert status == 200 and [p["id"] for p in config["presets"]] == ["p0", "p1"]
    assert "premove_geometry" in config and config["classic_pieces"] in (True, False)

    status, body, _ = call(srv, "POST", "/api/games", {"color": "white", "preset": "p0"})
    state = json.loads(body)
    gid = state["game"]["id"]
    assert status == 200 and len(state["game"]["legal"]) == 20

    collected = []
    reader = threading.Thread(target=lambda: collected.extend(read_events(srv.server_address[1], gid, 3)))
    reader.start()
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/move", {"uci": "e2e4", "ply": 0})
    assert status == 200 and json.loads(body)["game"]["thinking"]
    assert gate.entered.wait(5)
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/premove", {"uci": "g1f3", "ply": 1})
    assert status == 200 and json.loads(body)["game"]["premoves"] == ["g1f3"]
    gate.release.set()
    reader.join(10)
    assert len(collected) == 3
    versions = [v for v, _ in collected]
    assert versions == sorted(versions)
    last = collected[-1][1]["game"]
    # The stream may coalesce versions, but its last event holds both moves at once.
    assert [m["uci"] for m in last["history"]][:3] == ["e2e4", "e7e5", "g1f3"] or last["premove"] == "g1f3"
    assert wait_until(lambda: len(service.state(gid)["game"]["history"]) >= 3)
    gate.release.set()


def test_event_stream_sends_the_current_state_on_every_connect(server):
    srv, service, gate = server
    gid = service.new_game("white", "p1")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    for _ in range(2):  # a reconnect gets the full state again
        ((version, state),) = read_events(srv.server_address[1], gid, 1)
        assert version == service.state(gid)["version"]
        assert [m["uci"] for m in state["game"]["history"]] == ucis(service.state(gid))


def test_http_errors_carry_the_true_state(server):
    srv, service, _ = server
    gid = service.new_game("white", "p1")["game"]["id"]
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/move", {"uci": "e2e5", "ply": 0})
    payload = json.loads(body)
    assert status == 422 and payload["error"]["code"] == "illegal_move" and payload["state"]["game"]["id"] == gid
    status, body, _ = call(srv, "GET", "/api/games/unknown-1")
    assert status == 404 and json.loads(body)["error"]["code"] == "no_game"
    status, _, _ = call(srv, "GET", "/api/games/unknown-1/events")
    assert status == 404
    status, _, _ = call(srv, "POST", f"/api/games/{gid}/move", {"uci": 5})
    assert status == 400
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/resign", {})
    assert status == 200 and json.loads(body)["game"]["status"]["reason"] == "abandoned"
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/takeback", {})
    assert status == 409


def test_http_refuses_foreign_host_and_origin(server):
    srv, _, _ = server
    status, _, _ = call(srv, "GET", "/api/config", headers={"Host": "evil.example:80"})
    assert status == 403
    status, _, _ = call(srv, "POST", "/api/games", {"color": "white"}, headers={"Origin": "http://evil.example"})
    assert status == 403


def test_static_files_and_classic_pieces(server):
    srv, _, _ = server
    status, body, headers = call(srv, "GET", "/")
    assert status == 200 and b"<!doctype html>" in body.lower() and headers["Content-Type"].startswith("text/html")
    status, _, headers = call(srv, "GET", "/js/main.js")
    assert status == 200 and "javascript" in headers["Content-Type"]
    status, _, _ = call(srv, "GET", "/js/main.js", headers={"If-None-Match": headers["ETag"]})
    assert status == 304
    for name in sorted(CLASSIC_PIECES)[:2]:
        status, body, headers = call(srv, "GET", f"/pieces/classic/{name}")
        assert status == 200 and body.lstrip().startswith(b"<svg") and headers["Content-Type"].startswith("image/svg+xml")
    for path in ["/pieces/classic/NOTICE.md", "/../server.py", "/%2e%2e/server.py", "/pieces/classic/../../game.py"]:
        status, _, _ = call(srv, "GET", path)
        assert status == 404


def test_page_loads_nothing_from_other_sites():
    from chessbot.web2.server import STATIC_DIR

    for path in STATIC_DIR.rglob("*"):
        if path.suffix in (".html", ".css", ".js"):
            text = path.read_text(encoding="utf-8").replace("http://www.w3.org/2000/svg", "")  # a namespace, not a fetch
            assert "http://" not in text and "https://" not in text and "//cdn" not in text, path


# ------------------------------------------------------------ the launcher


def load_launcher():
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[1] / "scripts" / "serve2.py"
    spec = importlib.util.spec_from_file_location("serve2_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_launcher_gives_builtin_opponents_no_think_delay_by_default():
    from chessbot.web.game import Delayed

    serve2 = load_launcher()
    assert serve2.parse_args([]).think_delay == 0
    presets = serve2.build_presets(serve2.parse_args(["--player", "builtin"]))
    assert [p.id for p in presets] == ["builtin:greedy", "builtin:lookahead"]  # no random mover
    assert not any(isinstance(p.player, Delayed) for p in presets)
    service = GameService(presets, rng=random.Random(1))
    gid = service.new_game("white", "builtin:greedy")["game"]["id"]
    started = time.monotonic()
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid, 5) and time.monotonic() - started < 0.4  # was at least 0.5 s
    # The flag still adds a delay for anyone who wants one.
    delayed = serve2.build_presets(serve2.parse_args(["--player", "builtin:random", "--think-delay", "0.3"]))
    assert isinstance(delayed[0].player, Delayed) and delayed[0].player.seconds == 0.3


# ------------------------------------------------------------ the evaluation bar

from chessbot.web2.analysis import Evaluation, PythonAnalyzer, bottom_share, label, share  # noqa: E402


class FakeAnalyzer:
    """Scores a position by its move count; can be made to wait so a test can move on meanwhile."""

    description = "fake analyzer"

    def __init__(self, gated=False):
        self.calls: list[str] = []
        self.gated = gated
        self.entered = threading.Semaphore(0)
        self.go = threading.Semaphore(0)
        self.closed = False

    def evaluate(self, board):
        self.calls.append(board.fen())
        if self.gated:
            self.entered.release()
            assert self.go.acquire(timeout=10)
        return Evaluation(10 * len(board.move_stack), None, 1, 0.1, self.description)

    def close(self):
        self.closed = True


def analysis_service(analyzer, *players, **kw):
    presets = [Preset(f"p{i}", f"Opponent {i}", f"p{i}", p) for i, p in enumerate(players)]
    return GameService(presets, rng=random.Random(1), analyzer=analyzer, **kw)


def test_share_and_label_from_scores_mates_and_orientation():
    assert share(0, None) == 0.5 and label(0, None) == "0.0"
    assert share(400, None) == pytest.approx(10 / 11, abs=1e-4) and label(130, None) == "+1.3"
    assert share(-400, None) == pytest.approx(1 / 11, abs=1e-4) and label(-40, None) == "-0.4"
    assert share(5000, None) == 0.97 and share(-5000, None) == 0.03  # only a mate fills the bar
    assert share(None, 5) == 1.0 and label(None, 5) == "M5"
    assert share(None, -3) == 0.0 and label(None, -3) == "-M3"
    assert share(None, None, winner="white") == 1.0 and label(None, None, winner="black") == "0-1"
    white_ahead = share(200, None)
    assert bottom_share(white_ahead, "white") == white_ahead  # white at the bottom: white's part from the bottom
    assert bottom_share(white_ahead, "black") == pytest.approx(1 - white_ahead)  # flipped: black's part from the bottom


def test_python_analyzer_scores_from_whites_point_of_view():
    analyzer = PythonAnalyzer(300)
    black_up = chess.Board("4k3/8/8/8/8/8/8/q3K3 w - - 0 1")
    white_up = chess.Board("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1")
    assert analyzer.evaluate(black_up).public()["share"] < 0.5
    assert analyzer.evaluate(white_up).public()["share"] > 0.5
    mated = chess.Board("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1")
    mated.push_san("Ra8#")
    assert analyzer.evaluate(mated).public()["label"] == "1-0"


def test_no_analysis_runs_while_the_bar_is_off():
    analyzer = FakeAnalyzer()
    service = analysis_service(analyzer, Scripted(["e7e5", "g8f6"]))
    gid = service.new_game("white", "p0", analysis=False)["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    service.move(gid, "g1f3", ply=2)
    assert service.wait_idle(gid)
    assert service.wait_eval_idle()
    assert analyzer.calls == [] and service.state(gid)["game"]["eval"] is None
    # Switched on: the position on screen is evaluated and pushed; switched off: nothing more.
    service.set_analysis(gid, True)
    assert service.wait_eval_idle()
    assert service.state(gid)["game"]["eval"]["cp"] == 40
    calls = len(analyzer.calls)
    service.set_analysis(gid, False)
    service.takeback(gid)
    assert service.wait_eval_idle()
    assert len(analyzer.calls) == calls and service.state(gid)["game"]["eval"] is None
    service.close()


def test_an_evaluation_for_a_position_no_longer_on_screen_is_not_delivered():
    analyzer = FakeAnalyzer(gated=True)
    service = analysis_service(analyzer, Scripted(["e7e5"]))
    gid = service.new_game("white", "p0", analysis=True)["game"]["id"]
    assert analyzer.entered.acquire(timeout=5)  # evaluating the starting position
    service.move(gid, "e2e4", ply=0)  # the position moves on meanwhile
    assert service.wait_idle(gid)
    version = service.state(gid)["version"]
    published = []
    bump = service._bump
    service._bump = lambda game: (published.append(game.board.fen()), bump(game))
    analyzer.go.release()  # the stale result comes back
    assert wait_until(lambda: service.eval_dropped >= 1)
    assert published == [] and service.state(gid)["version"] == version
    assert service.state(gid)["game"]["eval"] is None  # the start position's value is not shown for 1. e4 e5
    # The position on screen is evaluated next and delivered.
    assert analyzer.entered.acquire(timeout=5)
    analyzer.go.release()
    assert service.wait_eval_idle()
    assert service.state(gid)["game"]["eval"]["cp"] == 20
    service.close()


def test_an_earlier_position_on_screen_is_evaluated_on_request():
    analyzer = FakeAnalyzer()
    service = analysis_service(analyzer, Scripted(["e7e5"]))
    gid = service.new_game("white", "p0", analysis=True)["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid) and service.wait_eval_idle()
    state = service.set_analysis(gid, True, view_ply=1)
    assert service.wait_eval_idle()
    view = service.state(gid)["game"]["eval_view"]
    assert view["ply"] == 1 and view["eval"]["cp"] == 10
    with pytest.raises(GameError):
        service.set_analysis(gid, True, view_ply=9)
    assert state["game"]["analysis"] is True
    service.close()


class CountingEngine:
    """Our deterministic Python engine, recording the node count of every search."""

    def __init__(self):
        from chessbot.engine import EnginePlayer

        self.inner = EnginePlayer(nodes=400)
        self.name = "counting"
        self.record: list[tuple[str, int]] = []

    def new_game(self):
        self.inner.new_game()

    def choose_move(self, board):
        move = self.inner.choose_move(board)
        self.record.append((move.uci(), self.inner.last_nodes))
        return move


def test_the_bar_does_not_change_the_opponents_moves_or_node_counts():
    def play(analyzer):
        engine = CountingEngine()
        service = analysis_service(analyzer, engine)
        gid = service.new_game("white", "p0", analysis=analyzer is not None)["game"]["id"]
        for _ in range(4):
            board = service._games[gid].board
            move = next(m for m in ("e2e4", "d2d4", "g1f3", "b1c3", "f1c4") if chess.Move.from_uci(m) in board.legal_moves)
            service.move(gid, move, ply=len(board.move_stack))
            assert service.wait_idle(gid, 30)
            service.wait_eval_idle(30)
        moves = ucis(service.state(gid))
        service.close()
        return moves, engine.record

    off = play(None)
    on = play(PythonAnalyzer(300))
    assert on == off and len(off[1]) == 4


def test_no_analysis_is_left_for_finished_or_evicted_games():
    analyzer = FakeAnalyzer(gated=True)
    service = analysis_service(analyzer, Scripted(), max_games=2)
    first = service.new_game("white", "p0", analysis=True)["game"]["id"]
    assert analyzer.entered.acquire(timeout=5)  # the worker is busy with the first game
    second = service.new_game("white", "p0", analysis=True)["game"]["id"]
    service.resign(second)  # finished
    third = service.new_game("white", "p0", analysis=True)["game"]["id"]  # evicts the finished game (cap of 2)
    assert second not in service._games
    assert all(key[0] in service._games for key in service._eval_wanted)  # nothing queued for it
    for _ in range(4):
        analyzer.go.release()
    assert service.wait_eval_idle()
    assert third in service._games and not service._eval_wanted
    workers = [t for t in threading.enumerate() if t.name == "web2-analysis"]
    assert len(workers) == 1  # one worker for the whole service, never one per game
    service.close()
    workers[0].join(5)
    assert not workers[0].is_alive() and analyzer.closed


def test_http_analysis_switch(server):
    srv, service, _ = server
    status, body, _ = call(srv, "POST", "/api/games", {"color": "white", "preset": "p1", "analysis": True})
    assert status == 200 and json.loads(body)["game"]["analysis"] is False  # this server has no analyzer
    gid = json.loads(body)["game"]["id"]
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/analysis", {"on": "yes"})
    assert status == 400
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/analysis", {"on": True, "ply": None})
    assert status == 200 and json.loads(body)["game"]["eval"] is None
    status, body, _ = call(srv, "GET", "/api/config")
    assert json.loads(body)["analysis"] is None


def test_launcher_leaves_out_the_random_mover_unless_named():
    serve2 = load_launcher()
    named = serve2.build_presets(serve2.parse_args(["--player", "builtin:random", "--player", "builtin:greedy"]))
    assert [p.id for p in named] == ["builtin:random", "builtin:greedy"]


def test_shipped_network_is_exported_outside_the_repository_and_removed():
    from pathlib import Path

    serve2 = load_launcher()
    setup = serve2.CoreSetup().prepare()
    try:
        assert setup.kind == "neural" and set(serve2.CORE_BASELINE_OPTIONS) < set(setup.options)
        path = Path(setup.options["EvalFile"])
        assert path.read_bytes()[:4] == b"CBNI"  # the core's integer format
        assert serve2.ROOT not in path.resolve().parents  # never written into the repository
        assert setup.label(50_000) == "Compiled core · neural · 50,000 nodes"
    finally:
        setup.cleanup()
    assert not path.exists()


# ------------------------------------------------------------ game review

from chessbot.web2.analysis import classify, move_loss  # noqa: E402


def finished_game(service, preset="p0"):
    """Fool's mate as black: 1. f3 e5 2. g4 Qh4#, the human (black) delivers mate."""
    gid = service.new_game("black", preset)["game"]["id"]
    assert service.wait_idle(gid)
    service.move(gid, "e7e5", ply=1)
    assert service.wait_idle(gid)
    service.move(gid, "d8h4", ply=3)
    state = service.state(gid)
    assert state["game"]["status"]["reason"] == "checkmate"
    return gid


def test_labels_follow_the_documented_thresholds():
    assert classify(0.0) == "good" and classify(0.0499) == "good"
    assert classify(0.05) == "inaccuracy" and classify(0.0999) == "inaccuracy"
    assert classify(0.10) == "mistake" and classify(0.1999) == "mistake"
    assert classify(0.20) == "blunder" and classify(0.9) == "blunder"
    assert classify(0.5, played_best=True) == "best"
    even, white_up = Evaluation(0, None, 1, 0, "t"), Evaluation(400, None, 1, 0, "t")
    assert move_loss(even, white_up, mover_is_white=True) == 0.0  # gaining is no loss
    assert move_loss(even, white_up, mover_is_white=False) == pytest.approx(10 / 11 - 0.5, abs=1e-3)
    # In a lost position (the bar near its 3% floor) a further bad move costs little.
    lost, more_lost = Evaluation(-1500, None, 1, 0, "t"), Evaluation(-3000, None, 1, 0, "t")
    assert classify(move_loss(lost, more_lost, mover_is_white=True)) == "good"


def test_review_is_refused_while_the_game_is_in_progress():
    service = analysis_service(None, Scripted(["e7e5"]), reviewer=PythonAnalyzer(200))
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    with pytest.raises(GameError) as err:
        service.start_review(gid)
    assert err.value.code == "game_in_progress" and err.value.status == 409
    assert service.state(gid)["game"]["review"] is None
    service.close()


def test_review_values_equal_independent_calls_to_the_same_engine():
    budget = 300
    service = analysis_service(None, Scripted(["f2f3", "g2g4"]), reviewer=PythonAnalyzer(budget))
    gid = finished_game(service)
    service.start_review(gid)
    review = service._games[gid].review
    review.thread.join(60)
    state = service.state(gid)["game"]["review"]
    assert state["state"] == "done" and state["done"] == state["total"] == 5
    independent = PythonAnalyzer(budget)
    board = chess.Board()
    for i, uci in enumerate([None, "f2f3", "e7e5", "g2g4", "d8h4"]):
        if uci:
            board.push_uci(uci)
        mine, theirs = review.evals[i], independent.evaluate(board)
        assert (mine.cp, mine.mate, mine.winner, mine.best) == (theirs.cp, theirs.mate, theirs.winner, theirs.best)
    moves = state["moves"]
    assert [m["san"] for m in moves] == ["f3", "e5", "g4", "Qh4#"]
    assert all(m["label"] in ("best", "good", "inaccuracy", "mistake", "blunder") for m in moves)
    assert moves[2]["label"] == "blunder" and moves[2]["best"] != "g2g4" and moves[2]["line"]  # g4 allows mate
    assert state["summary"]["white"]["counts"]["blunder"] >= 1
    assert state["positions"][-1]["label"] == "0-1"
    service.close()


def test_review_of_a_replaced_game_is_cancelled_and_its_thread_ends():
    gated = FakeAnalyzer(gated=True)
    service = analysis_service(None, Scripted(["f2f3", "g2g4"]), reviewer=gated)
    gid = finished_game(service)
    service.start_review(gid)
    review = service._games[gid].review
    assert gated.entered.acquire(timeout=5)  # analysing the first position
    service.new_game("white", "p0", replaces=gid)  # replaced: the review stops
    gated.go.release()
    review.thread.join(10)
    assert not review.thread.is_alive()
    assert review.state == "cancelled" and len(gated.calls) == 1 and review.done == 0
    service.close()


def test_a_review_in_the_background_does_not_change_a_later_games_moves():
    def play(review_running):
        engine = CountingEngine()
        reviewer = PythonAnalyzer(2000)
        service = analysis_service(None, engine, Scripted(["f2f3", "g2g4"]), reviewer=reviewer)
        if review_running:
            service.start_review(finished_game(service, preset="p1"))
        gid = service.new_game("white", "p0")["game"]["id"]
        for _ in range(3):
            board = service._games[gid].board
            move = next(m for m in ("e2e4", "d2d4", "g1f3", "b1c3") if chess.Move.from_uci(m) in board.legal_moves)
            service.move(gid, move, ply=len(board.move_stack))
            assert service.wait_idle(gid, 30)
        result = (ucis(service.state(gid)), engine.record)
        service.close()
        return result

    assert play(True) == play(False)


def test_http_review(server):
    srv, service, _ = server
    gid = service.new_game("white", "p1")["game"]["id"]
    status, body, _ = call(srv, "POST", f"/api/games/{gid}/review", {})
    assert status == 409 and json.loads(body)["error"]["code"] == "no_review"  # this server has no reviewer


class FailsOnce:
    """Raises on its first call, then plays scripted moves: a game it stops can be resumed."""

    name = "fails-once"

    def __init__(self, moves):
        self.moves = list(moves)
        self.failed = False

    def new_game(self):
        pass

    def choose_move(self, board):
        if not self.failed:
            self.failed = True
            raise RuntimeError("first call fails")
        return chess.Move.from_uci(self.moves.pop(0))


def test_a_game_the_opponent_stopped_is_not_reviewed_and_can_be_finished_after_a_take_back():
    service = analysis_service(None, FailsOnce(["e7e5", "g8f6"]), reviewer=PythonAnalyzer(200))
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    assert service.state(gid)["game"]["status"]["reason"] == "opponent_error"
    with pytest.raises(GameError) as err:  # it can still be resumed, so it is not over for good
        service.start_review(gid)
    assert err.value.code == "game_resumable"
    service.takeback(gid)
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    service.move(gid, "g1f3", ply=2)
    assert service.wait_idle(gid)
    service.resign(gid)
    state = service.state(gid)  # must not fail
    assert ucis(state) == ["e2e4", "e7e5", "g1f3", "g8f6"] and state["game"]["review"] is None
    service.start_review(gid)
    service._games[gid].review.thread.join(60)
    review = service.state(gid)["game"]["review"]
    assert review["state"] == "done" and len(review["positions"]) == 5 and len(review["moves"]) == 4
    service.close()


def test_a_change_to_the_moves_cancels_and_drops_a_review_in_progress():
    # Should a review ever exist for a game whose moves then change, the change drops it.
    gated = FakeAnalyzer(gated=True)
    service = analysis_service(None, Scripted(["f2f3", "g2g4"]), reviewer=gated)
    gid = finished_game(service)
    service.start_review(gid)
    game = service._games[gid]
    review = game.review
    assert gated.entered.acquire(timeout=5)  # the review is analysing the first position
    game.ended = "opponent_error"  # as if the game could be resumed
    service.takeback(gid)
    assert game.review is None and review.cancel.is_set()
    gated.go.release()
    review.thread.join(10)
    assert not review.thread.is_alive() and len(gated.calls) == 1
    assert service.state(gid)["game"]["review"] is None
    service.close()


def test_a_review_that_does_not_match_the_moves_is_discarded_not_indexed():
    service = analysis_service(None, Scripted(["f2f3", "g2g4"]), reviewer=PythonAnalyzer(200))
    gid = finished_game(service)
    service.start_review(gid)
    game = service._games[gid]
    game.review.thread.join(60)
    game.review.boards.pop()  # a review one position short of the game
    game.review.evals.pop()
    game.review.cache = None
    assert service.state(gid)["game"]["review"] is None  # discarded, no IndexError
    service.close()


def test_the_temporary_network_folder_is_removed_on_sigterm(tmp_path):
    import os
    import signal
    import subprocess
    import sys
    from pathlib import Path

    serve2 = load_launcher()
    if not serve2.CORE_BINARY.is_file():
        pytest.skip("the compiled core is not built, so no network is exported")
    env = dict(os.environ, TMPDIR=str(tmp_path))  # the launcher's temporary folder goes here, and only here
    proc = subprocess.Popen(
        [sys.executable, str(Path(serve2.__file__)), "--port", "0", "--player", "builtin:greedy", "--no-eval"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env,
    )
    try:
        for line in proc.stdout:
            if line.startswith("chessbot play interface 2:"):
                break
        assert list(tmp_path.glob("chessbot-web2-net-*")), "the network was not exported"
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=30)
    finally:
        if proc.poll() is None:
            proc.kill()
    assert proc.returncode == 0
    assert not list(tmp_path.glob("chessbot-web2-net-*"))


# ------------------------------------------------------------ clocks (#173)

from chessbot.web2.clock import (  # noqa: E402
    RESERVE_MS,
    EngineSpeed,
    GameClock,
    TimeControl,
    move_time_ms,
    node_budget,
    parse_time_control,
)


class FakeTime:
    """A clock the test moves by hand: ``now`` in monotonic seconds, ``wall`` in epoch seconds."""

    def __init__(self):
        self.t = 1000.0

    def now(self):
        return self.t

    def wall(self):
        return 1_700_000_000.0 + self.t

    def advance(self, seconds):
        self.t += seconds


class BudgetBot:
    """Plays like Scripted, takes a node budget per move and records it (no real search)."""

    def __init__(self, moves=(), cap=1_000_000, nps=1_000_000.0):
        self.name = "budget"
        self.moves = list(moves)
        self.nodes = cap
        self.speed = EngineSpeed(nps, overhead_ms=5.0)
        self.budgets: list[int] = []
        self.gate = None

    def new_game(self):
        pass

    def choose_move(self, board):
        return self.choose_move_nodes(board, self.nodes)

    def choose_move_nodes(self, board, nodes):
        self.budgets.append(nodes)
        if self.gate is not None:
            assert self.gate.wait(10)
            self.gate.clear()
        while self.moves:
            move = chess.Move.from_uci(self.moves.pop(0))
            if move in board.legal_moves:
                return move
        return next(iter(board.legal_moves))


def clock_service(player, clock):
    presets = [Preset("p0", "Bot", "p0", player)]
    return GameService(presets, rng=random.Random(1), now=clock.now, wall=clock.wall, timers=False)


def times(service, gid):
    c = service.state(gid)["game"]["clock"]
    return c["white_ms"], c["black_ms"], c["running"]


def test_time_controls_are_parsed_and_checked():
    assert parse_time_control(None) is None
    assert parse_time_control({"base_ms": 180_000, "inc_ms": 2_000}) == TimeControl(180_000, 2_000)
    assert TimeControl(180_000, 2_000).label == "3 min + 2 s" and TimeControl(60_000).label == "1 min"
    for bad in ({"base_ms": 1000}, {"base_ms": "60"}, {"base_ms": 60_000, "inc_ms": -1}, {"base_ms": 60_000, "inc_ms": 120_000}, 5):
        with pytest.raises(ValueError):
            parse_time_control(bad)


def test_clock_runs_only_for_the_side_to_move_and_adds_the_increment():
    clock = FakeTime()
    bot = BudgetBot(["e7e5", "b8c6"])
    bot.gate = threading.Event()
    service = clock_service(bot, clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000, 2_000))["game"]["id"]
    assert times(service, gid) == (60_000, 60_000, None)  # nothing runs before white's first move
    clock.advance(7)
    service.move(gid, "e2e4", ply=0)  # white's first move is not timed
    assert times(service, gid) == (60_000, 60_000, "black")
    clock.advance(5)  # the bot thinks for five seconds
    assert times(service, gid) == (60_000, 55_000, "black")
    bot.gate.set()
    assert service.wait_idle(gid)
    assert times(service, gid) == (60_000, 57_000, "white")  # 60 - 5 + 2
    clock.advance(3)
    assert times(service, gid) == (57_000, 57_000, "white")
    service.move(gid, "g1f3", ply=2)
    assert times(service, gid)[0] == 59_000 and times(service, gid)[2] == "black"  # 60 - 3 + 2
    bot.gate.set()
    assert service.wait_idle(gid)


def test_human_flag_fall_loses_and_a_late_move_is_refused():
    clock = FakeTime()
    service = clock_service(BudgetBot(["e7e5"]), clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    clock.advance(60.5)
    with pytest.raises(GameError) as err:
        service.move(gid, "g1f3", ply=2)
    assert err.value.code == "game_over"
    status = service.state(gid)["game"]["status"]
    assert status["reason"] == "timeout" and status["winner"] == "bot" and status["result"] == "0-1"
    assert "You ran out of time" in status["text"]
    assert times(service, gid) == (0, 60_000, None)


def test_flag_found_by_the_clock_check_without_any_request():
    clock = FakeTime()
    service = clock_service(BudgetBot(["e7e5"]), clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    version = service._games[gid].version
    clock.advance(61)
    service.check_clocks()
    game = service._games[gid]
    assert game.over and game.ended == "time" and game.version > version  # pushed on the event stream


def test_flag_fall_against_a_side_that_cannot_mate_is_a_draw():
    clock = FakeTime()
    service = clock_service(BudgetBot(), clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    with service._lock:  # set a position: white (the human) has a rook, black a bare king
        game = service._games[gid]
        game.board = chess.Board("8/8/4k3/8/8/8/4K3/4R3 w - - 0 60")
        game.clock.start(chess.WHITE, clock.now())
    clock.advance(61)
    service.check_clocks()
    status = service.state(gid)["game"]["status"]
    assert status["result"] == "1/2-1/2" and status["reason"] == "timeout_vs_insufficient"
    assert "too little material" in status["text"]
    # The other way round: the bare king's side runs out against the rook: a win.
    gid = service.new_game("black", "p0", time_control=TimeControl(60_000))["game"]["id"]
    with service._lock:
        game = service._games[gid]
        game.board = chess.Board("8/8/4k3/8/8/8/4K3/4R3 b - - 0 60")
        game.thinking = False
        game.epoch += 1
        game.clock.start(chess.BLACK, clock.now())
    clock.advance(61)
    service.check_clocks()
    status = service.state(gid)["game"]["status"]
    assert status["result"] == "1-0" and status["winner"] == "bot"


def test_bot_flag_fall_ends_the_game_and_its_late_answer_is_ignored():
    clock = FakeTime()
    bot = BudgetBot(["e7e5"])
    bot.gate = threading.Event()
    service = clock_service(bot, clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    clock.advance(70)
    service.check_clocks()
    bot.gate.set()
    assert wait_until(lambda: not service._games[gid].thinking)
    state = service.state(gid)["game"]
    assert state["status"]["reason"] == "timeout" and state["status"]["winner"] == "human"
    assert ucis({"game": state}) == ["e2e4"]


def test_premove_costs_no_time_and_gets_the_increment():
    clock = FakeTime()
    bot = BudgetBot(["e7e5"])
    bot.gate = threading.Event()
    service = clock_service(bot, clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(180_000, 2_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    clock.advance(1)
    service.premove(gid, "g1f3", ply=1)
    clock.advance(3)
    bot.gate.set()
    assert wait_until(lambda: len(service._games[gid].board.move_stack) >= 3)
    white, black, running = times(service, gid)
    assert white == 182_000  # the pre-move took no time, and the increment was added
    assert black == 180_000 - 4_000 + 2_000 and running == "black"
    bot.gate.set()
    assert service.wait_idle(gid)


def test_takeback_gives_no_time_back_and_the_side_to_move_runs():
    clock = FakeTime()
    service = clock_service(BudgetBot(["e7e5", "b8c6"]), clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    clock.advance(10)
    service.move(gid, "g1f3", ply=2)
    assert service.wait_idle(gid)
    clock.advance(4)
    before = times(service, gid)
    service.takeback(gid)
    after = times(service, gid)
    assert after == before and after[2] == "white"
    clock.advance(2)
    assert times(service, gid)[0] == before[0] - 2_000
    service.takeback(gid)  # back to the start: white's first move is untimed again
    assert times(service, gid)[2] is None


def test_reconnect_gets_times_as_of_the_moment_the_state_was_made():
    clock = FakeTime()
    service = clock_service(BudgetBot(["e7e5"]), clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    clock.advance(2)
    _, body = service.state_json(gid)
    first = json.loads(body)["game"]["clock"]
    clock.advance(5)  # nothing happened in between: a reconnect gets the same body ...
    _, again = service.state_json(gid)
    second = json.loads(again)["game"]["clock"]
    assert second == first
    # ... and counting down from its own stamp gives the true time now.
    now_wall_ms = clock.wall() * 1000
    assert first["white_ms"] - (now_wall_ms - first["as_of"]) == pytest.approx(60_000 - 7_000, abs=1)


def test_bot_budget_shrinks_as_its_clock_runs_down_and_is_capped_by_the_level():
    speed = EngineSpeed(1_000_000, overhead_ms=5)
    budgets = [node_budget(left, 0, speed, cap=10**9) for left in (300_000, 60_000, 20_000, 5_000, 1_000, 200)]
    assert budgets == sorted(budgets, reverse=True) and budgets[0] > budgets[-1]
    assert node_budget(300_000, 0, speed, cap=50_000) == 50_000
    assert node_budget(200, 0, speed, cap=50_000) == 64  # almost no time left: the smallest budget
    assert node_budget(10_000, 5_000, speed, cap=10**9) > node_budget(10_000, 0, speed, cap=10**9)
    # A slower move seen in play lowers the speed used at once; a faster one only a little.
    speed.observe(200_000, 405)
    assert speed.nps == pytest.approx(500_000)
    speed.observe(1_000_000, 505)
    assert speed.nps < 1_000_000


def test_service_gives_the_bot_a_smaller_budget_with_less_time():
    clock = FakeTime()
    bot = BudgetBot(["e7e5", "b8c6", "g8f6"], cap=10**9)
    service = clock_service(bot, clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(120_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    with service._lock:
        service._games[gid].clock.left_ms[chess.BLACK] = 10_000.0
    service.move(gid, "g1f3", ply=2)
    assert service.wait_idle(gid)
    assert bot.budgets[1] < bot.budgets[0]
    assert service.state(gid)["game"]["think_nodes"] == bot.budgets[1]
    # Without a clock the bot plays at its level's own budget.
    gid = service.new_game("white", "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    assert bot.budgets[-1] == bot.nodes and service.state(gid)["game"]["clock"] is None


@pytest.mark.parametrize("control", [TimeControl(60_000), TimeControl(15_000), TimeControl(180_000, 2_000)])
def test_the_bot_never_runs_out_of_time_through_its_own_slowness(control):
    """Play out the time manager over a 150-move game against an engine that is 40% slower
    than measured and pays its fixed cost twice over: the bot keeps time in hand."""
    speed = EngineSpeed(1_500_000, overhead_ms=8)
    clock = GameClock(control)
    t = 0.0
    clock.start(chess.BLACK, t)
    for _ in range(150):
        nodes = node_budget(clock.left(chess.BLACK, t), control.inc_ms, speed, cap=10**9)
        spent = 2 * speed.overhead_ms + nodes / (0.6 * speed.measured_nps) * 1000
        t += spent / 1000
        assert clock.moved(chess.BLACK, t), "the bot lost on time"
        clock.start(chess.BLACK, t)  # (the human's time does not matter here)
    assert clock.left(chess.BLACK, t) > 0
    assert move_time_ms(RESERVE_MS, 0) == 0  # the reserve is never planned for


def test_http_time_control(server):
    srv, service, _ = server
    status, body, _ = call(srv, "GET", "/api/config")
    config = json.loads(body)
    assert [c["id"] for c in config["time_controls"]] == ["60+0", "180+0", "180+2", "300+0", "600+0", "600+5", "900+10"]
    status, body, _ = call(srv, "POST", "/api/games", {"color": "white", "preset": "p1", "time": {"base_ms": 300_000, "inc_ms": 3_000}})
    clock = json.loads(body)["game"]["clock"]
    assert status == 200 and clock["base_ms"] == 300_000 and clock["inc_ms"] == 3_000 and clock["running"] is None
    status, body, _ = call(srv, "POST", "/api/games", {"color": "white", "time": {"base_ms": 5}})
    assert status == 400 and "between" in json.loads(body)["error"]["message"]


def test_a_real_flag_timer_ends_the_game_on_its_own():
    service = GameService([Preset("p0", "Bot", "p0", Scripted(["e7e5"]))], rng=random.Random(1))
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000))["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert service.wait_idle(gid)
    with service._lock:  # leave the human 50 ms and let the timer find it
        game = service._games[gid]
        game.clock.left_ms[chess.WHITE] = 50.0
        game.clock.since = service._now()
        service._schedule_flag(game, service._now())
    assert wait_until(lambda: service._games[gid].over, 2)
    assert service.state(gid)["game"]["status"]["reason"] == "timeout"


# ------------------------------------------------------------ named bots with levels (#173)

from chessbot.web2.levels import ALIASES, CORE_LADDER, DEFAULT_LEVEL, PYTHON_LADDER, details  # noqa: E402
from chessbot.web2.levels import public as level_public  # noqa: E402


@pytest.mark.parametrize("ladder", [CORE_LADDER, PYTHON_LADDER])
def test_the_ladder_has_named_levels_from_beginner_to_maximum(ladder):
    import re

    assert len(ladder) >= 8
    assert [lv.number for lv in ladder] == list(range(1, len(ladder) + 1))
    assert len({lv.name for lv in ladder}) == len(ladder)
    assert ladder[0].strength == "Beginner" and ladder[-1].strength == "Maximum"
    assert [lv.kind for lv in ladder[:2]] == ["greedy", "lookahead"]
    budgets = [lv.nodes for lv in ladder if lv.kind == "engine"]
    assert budgets == sorted(budgets) and len(set(budgets)) == len(budgets)  # strictly rising
    assert ladder[-1].timed_nodes > ladder[-1].nodes  # the top level is limited by the clock
    for lv in ladder:
        shown = level_public(lv, "Compiled core")
        # Names, strength words and descriptions carry no ratings and no node counts ...
        for text in (shown["name"], shown["strength"]):
            assert not re.search(r"\d", text), text
        assert not re.search(r"\b(elo|rating|rated)\b", (shown["description"] + shown["details"]).lower())
        # ... the exact configuration is in the details.
        if lv.kind == "engine":
            assert f"{lv.nodes:,}" in shown["details"] and "Compiled core" in shown["details"]


def test_old_opponent_ids_map_to_sensible_levels():
    numbers = {lv.id: lv.number for lv in CORE_LADDER}
    assert all(target in numbers for target in ALIASES.values())
    assert numbers[ALIASES["core:nodes=50000"]] == 7 and numbers[ALIASES["core:nodes=400000"]] == 8
    assert numbers[ALIASES["builtin:random"]] == 1 and numbers[ALIASES["builtin:lookahead"]] == 2
    assert DEFAULT_LEVEL == numbers[ALIASES["core:nodes=50000"]]  # the old default stays the default strength
    assert "60,000 nodes per move" in details(CORE_LADDER[6], "Compiled core")


def test_service_shows_levels_and_resolves_old_ids():
    presets = [Preset("level:1", "Sprout", "level:1", Scripted()), Preset("level:7", "Atlas", "level:7", Scripted())]
    bots = {"level:1": level_public(CORE_LADDER[0], "x"), "level:7": level_public(CORE_LADDER[6], "x")}
    service = GameService(presets, rng=random.Random(1), bots=bots,
                          aliases={"core:nodes=50000": "level:7", "gone": "level:42"})
    config = service.config()
    assert [(p["id"], p["name"], p["level"]) for p in config["presets"]] == [("level:1", "Sprout", 1), ("level:7", "Atlas", 7)]
    assert config["aliases"] == {"core:nodes=50000": "level:7"}  # an alias to nothing is dropped
    state = service.new_game("white", "core:nodes=50000")
    assert state["game"]["preset"] == "level:7" and state["game"]["opponent"] == "Atlas"
    assert state["game"]["bot"]["strength"] == "Expert" and state["game"]["bot"]["level"] == 7


def test_launcher_builds_the_ladder():
    serve2 = load_launcher()
    if not serve2.CORE_BINARY.is_file():
        pytest.skip("the compiled core is not built")
    presets, shown = serve2.build_opponents(serve2.parse_args([]))
    try:
        assert presets[0].id == f"level:{DEFAULT_LEVEL}"  # the default comes first
        assert sorted(p.id for p in presets) == sorted(lv.id for lv in CORE_LADDER)
        by_id = {p.id: p for p in presets}
        assert type(by_id["level:1"].player).__name__ == "BuiltinGreedy"
        assert type(by_id["level:2"].player).__name__ == "BuiltinLookahead"
        for lv in CORE_LADDER[2:]:
            bot = by_id[lv.id].player
            assert bot.nodes == lv.nodes and bot.max_nodes == (lv.timed_nodes or lv.nodes)
            assert bot.speed is not None and bot.speed.nps > 0
            assert by_id[lv.id].label == lv.name and shown[lv.id]["level"] == lv.number
        # A level plays at its own budget without a clock: the core is asked for exactly that.
        move = by_id["level:3"].player.choose_move(chess.Board())
        assert move in chess.Board().legal_moves and by_id["level:3"].player.last_nodes <= 100 * 2
    finally:
        for p in presets:
            close = getattr(p.player, "close", None)
            if close:
                close()


# ------------------------------------------------------------ the review in plain language (#173)

import re  # noqa: E402

from chessbot.web2.explain import Voice, explain_move, summarise  # noqa: E402


def ev_cp(cp):
    return Evaluation(cp, None, 1, 0.0, "test")


def ev_mate(n):
    return Evaluation(None, n, 1, 0.0, "test")


# Each case: a position, the move played, its label, the engine's scores before and after
# (white's point of view), the engine's preferred line and its answer to the move played,
# and the facts a person checked by hand on the board. Facts are asserted, not wording.
# (kind, side, {field: value}) means: a fact of that kind, on that side, with at least those fields.
EXPLAIN_CASES = [
    ("fools_mate", "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2", "g2g4", "blunder",
     ev_cp(-50), ev_mate(-1), ["e2e4"], ["d8h4"],
     [("allows_mate", "played", {"in": 1, "line_mates": True})]),
    ("back_rank", "4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "d1d7", "blunder",
     ev_cp(0), ev_mate(-1), ["h2h3"], ["e8e1"],
     [("allows_mate", "played", {"in": 1, "back_rank": True})]),
    ("knight_into_pawn", "rnbqkbnr/ppp2ppp/8/3pp3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 3", "f3d4", "blunder",
     ev_cp(0), ev_cp(-300), ["e2e3"], ["e5d4"],
     [("loses_material", "played", {"square": "d4", "piece": "knight", "loss": 3, "how": "moved_piece"})]),
    ("ignored_threat", "rnbqkbnr/p1pp1ppp/8/1p2p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq b6 0 3", "a2a3", "blunder",
     ev_cp(0), ev_cp(-300), ["c4b3"], ["b5c4"],
     [("loses_material", "played", {"square": "c4", "piece": "bishop", "how": "ignored_threat"}),
      ("saves_piece", "better", {"square": "c4", "piece": "bishop", "to": "b3"})]),
    ("defender_moved", "4r1k1/8/8/4B3/8/5N2/8/6K1 w - - 0 1", "f3h4", "blunder",
     ev_cp(100), ev_cp(-200), ["g1f2"], ["e8e5"],
     [("loses_material", "played", {"square": "e5", "piece": "bishop", "how": "defender_moved", "loss": 3})]),
    ("fork_allowed", "6k1/8/8/4n3/8/8/5P1P/2Q3K1 w - - 0 1", "c1d2", "blunder",
     ev_cp(800), ev_cp(-100), ["c1c4"], ["e5f3", "g1g2", "f3d2"],
     [("loses_material", "played", {"square": "d2", "piece": "queen", "loss": 9}),
      ("fork", "played", {"square": "f3", "piece": "knight", "check": True})]),
    ("pin_allowed", "4kb2/8/8/8/8/2N5/PP1P4/4K3 w - - 0 1", "d2d3", "inaccuracy",
     ev_cp(300), ev_cp(250), ["a2a3"], ["f8b4"],
     [("pin", "played", {"pinned": "c3", "behind": "e1", "absolute": True})]),
    ("skewer_allowed", "7k/8/8/6Q1/8/b4K2/8/8 w - - 0 1", "f3e3", "blunder",
     ev_cp(600), ev_cp(-300), ["f3f4"], ["a3c1", "e3e4", "c1g5"],
     [("skewer", "played", {"front": "e3", "behind": "g5"}),
      ("loses_material", "played", {"square": "g5", "piece": "queen"})]),
    ("promotion_allowed", "1R6/8/7k/8/8/8/1p6/7K w - - 0 1", "b8a8", "blunder",
     ev_cp(450), ev_cp(-400), ["b8b2"], ["b2b1q"],
     [("allows_promotion", "played", {"square": "b2"})]),
    ("gives_up_castling", "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4", "e1e2", "inaccuracy",
     ev_cp(30), ev_cp(-20), ["e1g1"], ["f6e4"],
     [("gives_up_castling", "played", {}), ("castles", "better", {"file": "e"})]),
    ("knight_rim", chess.STARTING_FEN, "g1h3", "inaccuracy",
     ev_cp(30), ev_cp(-20), ["g1f3"], ["e7e5"],
     [("knight_rim", "played", {"square": "h3", "reach": 4, "better_square": "f3", "better_reach": 8}),
      ("develops", "better", {"piece": "knight", "to": "f3"})]),
    ("early_queen", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "d1h5", "inaccuracy",
     ev_cp(30), ev_cp(-30), ["g1f3"], ["g7g6"],
     [("early_queen", "played", {"square": "h5", "chased_by": "...g6"})]),
    ("same_piece_twice", "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "f3g5", "inaccuracy",
     ev_cp(40), ev_cp(-20), ["f1c4"], ["d7d5"],
     [("same_piece_twice", "played", {"piece": "knight", "square": "g5"}),
      ("develops", "better", {"piece": "bishop", "to": "c4"})]),
    ("knight_fork_missed", "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "e1e2", "blunder",
     ev_cp(300), ev_cp(-200), ["d5c7", "e8d7", "c7a8"], ["a8a5"],
     [("fork", "better", {"square": "c7", "check": True}),
      ("wins_material", "better", {"gain": 5})]),
    ("pin_missed", "4k3/3n4/8/8/8/8/8/4KB2 w - - 0 1", "e1d1", "inaccuracy",
     ev_cp(100), ev_cp(50), ["f1b5"], ["e8e7"],
     [("pin", "better", {"pinned": "d7", "behind": "e8", "absolute": True})]),
    ("skewer_missed", "8/q2k4/8/8/8/8/8/4K2R w - - 0 1", "e1d2", "blunder",
     ev_cp(400), ev_cp(-400), ["h1h7", "d7c6", "h7a7"], ["a7g1"],
     [("skewer", "better", {"front": "d7", "behind": "a7"}), ("wins_material", "better", {"gain": 9})]),
    ("discovered_check_missed", "4k3/8/8/4N3/2q5/8/8/4R1K1 w - - 0 1", "g1h1", "blunder",
     ev_cp(900), ev_cp(-100), ["e5c4", "e8d7", "c4e5"], ["c4c1"],
     [("discovered", "better", {"target": "e8", "square": "e1", "moved": "c4", "check": True}),
      ("wins_material", "better", {"gain": 9})]),
    ("mate_in_one_missed", "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "g1f1", "blunder",
     ev_mate(1), ev_cp(500), ["a1a8"], ["g8f8"],
     [("mates", "better", {"in": 1})]),
    ("mate_in_two_missed", "6k1/8/8/8/8/8/R7/1R4K1 w - - 0 1", "g1g2", "inaccuracy",
     ev_mate(2), ev_mate(3), ["a2a7", "g8f8", "b1b8"], ["g8f8"],
     [("forces_mate", "better", {"in": 2, "line_mates": True})]),
    ("free_pawn_missed", "rnbqkbnr/pppp1ppp/8/4p3/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2", "a2a3", "inaccuracy",
     ev_cp(100), ev_cp(20), ["d4e5", "b8c6", "g1f3"], ["e5d4"],
     [("wins_material", "better", {"gain": 1, "takes": "e5", "taken": "pawn"})]),
    ("trade_instead_of_losing", "rnbqkb1r/pppp1pp1/5n1p/4p1B1/4P3/8/PPPP1PPP/RN1QKBNR w KQkq - 0 4", "a2a3", "blunder",
     ev_cp(0), ev_cp(-300), ["g5f6", "d8f6"], ["h6g5"],
     [("loses_material", "played", {"square": "g5", "piece": "bishop", "how": "ignored_threat"}),
      ("trades_instead", "better", {"piece": "bishop", "for": "knight", "square": "f6"})]),
    ("trade_when_ahead", "3q1rk1/5ppp/8/8/8/8/5PPP/RR1Q2K1 w - - 0 1", "h2h3", "inaccuracy",
     ev_cp(600), ev_cp(550), ["d1d8", "f8d8"], ["d8d1"],
     [("trade_when_ahead", "better", {"lead": 5, "piece": "queen", "square": "d8"})]),
    ("castle_off_open_file", "r1bqk2r/pppp1ppp/2n2n2/2b5/2B5/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5", "h2h3", "inaccuracy",
     ev_cp(50), ev_cp(0), ["e1g1"], ["d8e7"],
     [("castles", "better", {"file": "e", "open": True})]),
    ("passed_pawn_push", "8/8/8/3P4/8/8/k7/4K3 w - - 0 1", "e1d2", "inaccuracy",
     ev_cp(600), ev_cp(500), ["d5d6"], ["a2b3"],
     [("passed_pawn", "better", {"square": "d6", "promotes": False, "seventh": False})]),
    ("passed_pawn_seventh", "8/8/3P4/8/8/8/k7/4K3 w - - 0 1", "e1d2", "inaccuracy",
     ev_cp(700), ev_cp(600), ["d6d7"], ["a2b3"],
     [("passed_pawn", "better", {"square": "d7", "seventh": True})]),
    ("promotes", "8/3P4/8/8/8/8/k7/4K3 w - - 0 1", "e1d2", "mistake",
     ev_cp(900), ev_cp(800), ["d7d8q"], ["a2b3"],
     [("passed_pawn", "better", {"square": "d8", "promotes": True})]),
    ("develops", chess.STARTING_FEN, "a2a3", "inaccuracy",
     ev_cp(30), ev_cp(-10), ["g1f3"], ["e7e5"],
     [("develops", "better", {"piece": "knight", "to": "f3"})]),
    ("centre", chess.STARTING_FEN, "h2h4", "inaccuracy",
     ev_cp(30), ev_cp(-10), ["e2e4"], ["d7d5"],
     [("centre", "better", {"square": "e4"})]),
    ("check_only", "6k1/8/8/8/8/8/8/R5K1 w - - 0 1", "g1g2", "inaccuracy",
     ev_cp(500), ev_cp(450), ["a1a8"], ["g8f7"],
     [("check", "better", {"square": "a8"})]),
    ("relative_pin_missed", "3qk3/8/8/3n4/8/8/8/R3K3 w - - 0 1", "e1e2", "inaccuracy",
     ev_cp(-300), ev_cp(-350), ["a1d1"], ["d5c3"],
     [("pin", "better", {"pinned": "d5", "behind": "d8", "absolute": False})]),
    ("black_knight_hangs", "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/3P1N2/PPP2PPP/RNBQKB1R b KQkq - 0 3", "f6d5", "blunder",
     ev_cp(0), ev_cp(300), ["b8c6"], ["e4d5"],
     [("loses_material", "played", {"square": "d5", "piece": "knight", "how": "moved_piece", "by": "exd5"})]),
    ("capture_loses_piece", "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/3P4/PPP2PPP/RNBQKBNR b KQkq - 0 3", "f6e4", "blunder",
     ev_cp(0), ev_cp(200), ["b8c6"], ["d3e4"],
     [("loses_material", "played", {"square": "e4", "piece": "knight", "how": "moved_piece", "took": "pawn"})]),
    ("scholars_mate", "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", "g8f6", "blunder",
     ev_cp(50), ev_mate(1), ["g7g6"], ["h5f7"],
     [("allows_mate", "played", {"in": 1, "line_mates": True})]),
    ("defender_of_rook_moved", "6k1/5ppp/8/8/8/8/1q3PPP/R3R1K1 w - - 0 1", "e1e3", "blunder",
     ev_cp(100), ev_cp(-400), ["a1b1"], ["b2a1"],
     [("loses_material", "played", {"square": "a1", "piece": "rook", "how": "defender_moved", "loss": 5})]),
    ("rook_already_attacked", "r5k1/5ppp/8/8/8/8/1q3PPP/R3R1K1 w - - 0 1", "g1f1", "blunder",
     ev_cp(-400), ev_cp(-900), ["a1b1"], ["b2a1", "e1a1", "a8a1"],
     [("loses_material", "played", {"square": "a1", "piece": "rook", "how": "ignored_threat"})]),
    ("praise_fork", "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7", "best",
     ev_cp(300), ev_cp(300), [], ["e8d7", "c7a8"],
     [("fork", "better", {"square": "c7"})]),
    ("praise_mate", "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "a1a8", "best",
     ev_mate(1), Evaluation(None, None, 0, 0.0, "t", winner="white"), [], [],
     [("mates", "better", {"in": 1})]),
]


def _explain_case(case, human=True):
    _, fen, played, label, before, after, best, reply, _ = case
    board = chess.Board(fen)
    return explain_move(board, chess.Move.from_uci(played), label, before, after, best, reply,
                        Voice(human, "Atlas"), seed="test")


def test_the_hand_checked_set_covers_every_motif():
    assert len(EXPLAIN_CASES) >= 30
    kinds = {kind for case in EXPLAIN_CASES for kind, _, _ in case[-1]}
    for motif in ("allows_mate", "loses_material", "fork", "pin", "skewer", "discovered", "allows_promotion",
                  "gives_up_castling", "mates", "forces_mate", "wins_material", "saves_piece", "trades_instead",
                  "trade_when_ahead", "castles", "passed_pawn", "develops", "centre", "check", "knight_rim",
                  "early_queen", "same_piece_twice"):
        assert motif in kinds, motif
    for case in EXPLAIN_CASES:  # every case is a legal position and legal lines
        board = chess.Board(case[1])
        assert board.is_valid(), case[0]
        assert chess.Move.from_uci(case[2]) in board.legal_moves, case[0]


@pytest.mark.parametrize("case", EXPLAIN_CASES, ids=[c[0] for c in EXPLAIN_CASES])
def test_explanations_state_the_hand_checked_facts(case):
    result = _explain_case(case)
    assert result is not None, case[0]
    facts = [f.public() for f in result.facts]
    for kind, side, fields in case[-1]:
        matching = [f for f in facts if f["kind"] == kind and f["side"] == side]
        assert matching, f"{case[0]}: no {kind} ({side}) in {facts}"
        assert any(all(f.get(k) == v for k, v in fields.items()) for f in matching), f"{case[0]}: {matching} lacks {fields}"
    assert result.played  # there is always something to read
    if case[3] != "best":
        assert result.swing and "→" in result.swing


PIECE_PHRASE = re.compile(r"\b(king|queen|rook|bishop|knight|pawn) on ([a-h][1-8])\b")
SQUARE = re.compile(r"(?<![A-Za-z0-9])([a-h][1-8])(?![0-9])")


def assert_names_only_what_is_there(result):
    """The text names nothing that is not there:

    * every piece a fact refers to is on its square, in its colour, in the position the
      fact is about;
    * every "<piece> on <square>" in the text is one of those references;
    * every other square in the text is a square a fact names, or part of a move in
      notation that is legal in one of the positions the explanation is about.
    """
    boards = result.boards
    refs = set()
    fact_squares = set()
    for f in result.facts:
        for color, piece_type, square, key in f.refs:
            assert key in boards, (f.kind, key)
            assert boards[key].piece_at(square) == chess.Piece(piece_type, color), (f.kind, chess.square_name(square), key)
            refs.add((chess.piece_name(piece_type), chess.square_name(square)))
            fact_squares.add(chess.square_name(square))
        for value in f.data.values():
            for item in (value if isinstance(value, list) else [value]):
                if isinstance(item, str):
                    fact_squares.update(SQUARE.findall(item))
    text = " ".join(t for t in (result.played, result.better or "") if t)
    for name, square in PIECE_PHRASE.findall(text):
        assert (name, square) in refs, (name, square, text)
    sans = set()
    for b in boards.values():
        for m in b.legal_moves:
            san = b.san(m)
            sans.update({san, san.rstrip("+#")})
    words = re.findall(r"[A-Za-z0-9=+#\-]+", text.replace("...", " "))
    for word in words:
        if word in sans or word.rstrip("+#") in sans:
            continue
        for square in SQUARE.findall(word):
            assert square in fact_squares, (square, word, text)


@pytest.mark.parametrize("case", EXPLAIN_CASES, ids=[c[0] for c in EXPLAIN_CASES])
def test_explanations_never_name_a_piece_or_square_that_is_not_there(case):
    for human in (True, False):
        result = _explain_case(case, human)
        if result is not None:
            assert_names_only_what_is_there(result)


def test_explanation_wording_is_stable_and_speaks_to_the_right_side():
    case = next(c for c in EXPLAIN_CASES if c[0] == "knight_into_pawn")
    first, again = _explain_case(case), _explain_case(case)
    assert first.played == again.played and first.better == again.better  # the same every time it is drawn
    mine, theirs = _explain_case(case, True), _explain_case(case, False)
    assert "your knight on d4" in mine.played.lower() and "Atlas's knight on d4" in theirs.played
    # No engine jargon and no centipawns in the main text.
    for c in EXPLAIN_CASES:
        r = _explain_case(c)
        text = (r.played + " " + (r.better or "")).lower()
        assert not re.search(r"centipawn|\bcp\b|[+-]\d+\.\d|\bnodes?\b|\bply\b|\bpv\b", text), (c[0], text)


def test_moves_that_are_fine_get_no_explanation_or_only_concrete_praise():
    board = chess.Board()
    assert explain_move(board, chess.Move.from_uci("e2e4"), "good", ev_cp(30), ev_cp(30), ["d2d4"], ["e7e5"],
                        Voice(True)) is None
    assert explain_move(board, chess.Move.from_uci("e2e4"), "best", ev_cp(30), ev_cp(30), [], ["e7e5"],
                        Voice(True)) is None  # nothing concrete to praise
    praise = _explain_case(next(c for c in EXPLAIN_CASES if c[0] == "praise_fork"))
    assert "fork" in praise.played


def test_material_is_claimed_only_when_the_engine_agrees():
    # The same knight blunder, but the engine's score after it does not show the piece lost:
    # nothing about losing a knight is said.
    case = next(c for c in EXPLAIN_CASES if c[0] == "knight_into_pawn")
    board = chess.Board(case[1])
    result = explain_move(board, chess.Move.from_uci("f3d4"), "inaccuracy", ev_cp(0), ev_cp(-60), ["e2e3"], ["e5d4"],
                          Voice(True))
    assert not any(f.kind == "loses_material" for f in result.facts)
    assert "knight" not in result.played


def test_game_summary_names_turning_points_and_things_to_work_on():
    moves = []
    for i, case in enumerate(EXPLAIN_CASES[:8]):
        result = _explain_case(case)
        moves.append({"ply": 2 * i + 1, "color": "white", "san": case[2], "label": case[3], "loss": 0.3 if case[3] == "blunder" else 0.06,
                      "explain": result.public()})
    summary = summarise(moves, "white", "Atlas")
    assert summary["turning_points"] and len(summary["turning_points"]) <= 3
    assert all("(you, blunder)" in t["text"] for t in summary["turning_points"])
    assert 1 <= len(summary["work_on"]) <= 2
    assert "flagged" in summary["overview"]
    clean = summarise([], "white", "Atlas")
    assert clean["turning_points"] == [] and "no move" in clean["overview"]


def test_full_reviewed_games_have_an_explanation_for_every_flagged_move():
    """A few whole games against the greedy built-in, reviewed by the Python engine: every move
    the review flags has an explanation, none names anything that is not on the board, the
    game summary is there, and nothing of it is sent while the game is in progress."""
    from chessbot.web.game import BuiltinGreedy

    for seed in (1, 2, 3):
        rng = random.Random(seed)
        service = analysis_service(None, BuiltinGreedy(seed=seed), reviewer=PythonAnalyzer(400))
        gid = service.new_game("white", "p0")["game"]["id"]
        for _ in range(14):
            game = service._games[gid]
            if game.over:
                break
            moves = list(game.board.legal_moves)
            captures = [m for m in moves if game.board.is_capture(m)]
            move = rng.choice(captures if captures and rng.random() < 0.5 else moves)
            service.move(gid, move.uci(), ply=len(game.board.move_stack))
            assert service.wait_idle(gid, 30)
            assert service.state(gid)["game"]["review"] is None  # nothing during the game
        if not service._games[gid].over:
            service.resign(gid)
        service.start_review(gid)
        service._games[gid].review.thread.join(240)
        review = service.state(gid)["game"]["review"]
        assert review["state"] == "done" and review["summary_text"] is not None
        flagged = [m for m in review["moves"] if m.get("label") in ("inaccuracy", "mistake", "blunder")]
        assert flagged, "these games should contain mistakes"
        internal = service._games[gid].review
        human = service._games[gid].human
        for m in [m for m in review["moves"] if m.get("explain")]:
            assert m.get("explain")["played"], m
        for m in flagged:
            assert m.get("explain") and m["explain"]["played"], m
        for m in [m for m in review["moves"] if m.get("explain")]:
            i = m["ply"] - 1
            board = internal.boards[i]
            best_line, reply_line = internal.lines[i]
            # The text served is exactly what the checked function gives for the same lines and voice.
            again = explain_move(board, chess.Move.from_uci(m["uci"]), m["label"], internal.evals[i], internal.evals[i + 1],
                                 best_line, reply_line, Voice(board.turn == human, "Opponent 0"), seed=gid)
            assert again is not None and again.public() == m["explain"]
            assert_names_only_what_is_there(again)
        service.close()


def test_launcher_builds_the_ladder_without_the_compiled_core(tmp_path):
    """Without a built core the engine levels are the Python engine with the network; one
    level plays an untimed and a timed move, and the service closes every bot."""
    from chessbot.web2.bots import PythonBot

    serve2 = load_launcher()
    serve2.CORE_BINARY = tmp_path / "no-such-core"
    presets, shown = serve2.build_opponents(serve2.parse_args([]))
    by_id = {p.id: p for p in presets}
    assert sorted(by_id) == sorted(lv.id for lv in PYTHON_LADDER)
    bot = by_id["level:3"].player
    assert isinstance(bot, PythonBot) and bot.nodes == 30 and bot.speed.nps > 0
    assert "Python engine" in shown["level:9"]["details"] and "25,000" in shown["level:9"]["details"]
    service = GameService(presets, rng=random.Random(1), bots=shown)
    for control in (None, TimeControl(60_000)):
        gid = service.new_game("white", "level:3", time_control=control)["game"]["id"]
        service.move(gid, "e2e4", ply=0)
        assert service.wait_idle(gid, 60)
        state = service.state(gid)["game"]
        assert len(state["history"]) == 2 and state["opponent"] == "Bramble"
        assert (state["think_nodes"] is None) == (control is None)
    service.close()


# ------------------------------------------------------------ the pre-move queue (issue 176)


def _queue_game(gate, color="white"):
    service = service_for(gate)
    gid = service.new_game(color, "p0")["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    assert gate.entered.wait(5)
    return service, gid


def test_queued_premoves_are_played_one_after_the_other_across_opponent_moves():
    gate = Gate(["e7e5", "b8c6", "g8f6"])
    service, gid = _queue_game(gate)
    for uci in ["g1f3", "b1c3", "f1c4"]:
        qlen = len(service.state(gid)["game"]["premoves"])
        service.premove(gid, uci, ply=1, qlen=qlen)
    assert service.state(gid)["game"]["premoves"] == ["g1f3", "b1c3", "f1c4"]
    gate.open()
    assert wait_until(lambda: len(gate.seen) == 4)
    assert service.wait_idle(gid)
    state = service.state(gid)
    assert ucis(state)[:7] == ["e2e4", "e7e5", "g1f3", "b8c6", "b1c3", "g8f6", "f1c4"]
    assert state["game"]["premoves"] == [] and state["game"]["your_turn"]
    # The opponent was asked after each pre-move, never before the earlier ones were on the board.
    assert gate.seen[1] == "e2e4 e7e5 g1f3" and gate.seen[2] == "e2e4 e7e5 g1f3 b8c6 b1c3"


def test_an_illegal_premove_in_the_middle_drops_everything_after_it():
    gate = Gate(["e7e5", "b8c6"])
    service, gid = _queue_game(gate)
    for uci in ["g1f3", "e4e5", "d2d4"]:
        service.premove(gid, uci, ply=1)
    gate.open()
    assert wait_until(lambda: len(gate.seen) >= 2)
    gate.release.set()
    assert service.wait_idle(gid)
    state = service.state(gid)
    assert ucis(state) == ["e2e4", "e7e5", "g1f3", "b8c6"]
    assert state["game"]["premoves"] == [] and state["game"]["your_turn"]
    assert state["game"]["notice"]["kind"] == "premove_cancelled"
    assert state["game"]["notice"]["uci"] == "e4e5" and state["game"]["notice"]["dropped"] == 2


def test_cancel_last_cancel_all_and_stale_requests():
    gate = Gate(["e7e5"])
    service, gid = _queue_game(gate)
    service.premove(gid, "g1f3", ply=1, qlen=0)
    service.premove(gid, "f3g5", ply=1, qlen=1)  # starts from where the earlier pre-move ends
    with pytest.raises(GameError) as err:
        service.premove(gid, "b1c3", ply=1, qlen=0)  # made against a queue that is gone
    assert err.value.code == "stale_position"
    with pytest.raises(GameError):
        service.premove(gid, "f3g5", ply=1, qlen=2)  # the knight has moved on to g5; f3 is empty
    state = service.premove(gid, None, ply=1, qlen=2, clear="last")
    assert state["game"]["premoves"] == ["g1f3"]
    with pytest.raises(GameError) as err:
        service.premove(gid, None, ply=1, qlen=2, clear="last")
    assert err.value.code == "stale_position"
    assert service.premove(gid, None, ply=1)["game"]["premoves"] == []
    gate.open()
    assert service.wait_idle(gid)


def test_the_queue_is_limited_and_entry_follows_the_planned_position():
    gate = Gate(["e7e5"])
    service, gid = _queue_game(gate)
    with pytest.raises(GameError):
        service.premove(gid, "f3g5", ply=1, qlen=0)  # no knight on f3 yet
    for i, uci in enumerate(["g1f3", "f3g1"] * 5):
        service.premove(gid, uci, ply=1, qlen=i)
    with pytest.raises(GameError) as err:
        service.premove(gid, "g1f3", ply=1, qlen=10)
    assert err.value.code == "queue_full"
    gate.open()
    assert service.wait_idle(gid)


def test_the_queue_is_in_the_state_after_a_reload_and_cleared_by_takeback_resign_and_new_game():
    gate = Gate(["e7e5"])
    service, gid = _queue_game(gate)
    service.premove(gid, "g1f3", ply=1)
    service.premove(gid, "b1c3", ply=1)
    assert service.state(gid)["game"]["premoves"] == ["g1f3", "b1c3"]  # what a reloaded page is sent
    assert service._json(service._games[gid])  # and the stream carries the same snapshot
    assert service.takeback(gid)["game"]["premoves"] == []
    gate.open()
    assert service.wait_idle(gid)
    service.move(gid, "d2d4")
    # (the opponent is free now: queue while it answers is not possible, so check resign and new game directly)
    game = service._games[gid]
    game.premoves.append(chess.Move.from_uci("g1f3"))
    assert service.resign(gid)["game"]["premoves"] == []
    gate.open()


def test_a_new_game_clears_the_queue_of_the_game_it_replaces():
    gate = Gate(["e7e5"])
    service, gid = _queue_game(gate)
    service.premove(gid, "g1f3", ply=1)
    old = service._games[gid]
    new = service.new_game("white", "p0", replaces=gid)["game"]
    assert old.premoves == [] and new["premoves"] == []
    gate.open()


def test_the_premove_table_does_not_depend_on_the_position():
    import inspect

    assert not inspect.signature(premove_geometry).parameters
    one = GameService([Preset("p0", "Bot", "p0", Scripted())], rng=random.Random(1))
    two = GameService([Preset("p0", "Bot", "p0", Scripted())], rng=random.Random(2))
    gid = two.new_game("white", "p0")["game"]["id"]
    two.move(gid, "e2e4", ply=0)
    assert one.config()["premove_geometry"] == two.config()["premove_geometry"] == premove_geometry()


def test_reply_delay_holds_the_reply_and_charges_the_bot_not_the_player():
    clock = FakeTime()
    bot = BudgetBot(["e7e5", "b8c6"])
    service = clock_service(bot, clock)
    gid = service.new_game("white", "p0", time_control=TimeControl(60_000), reply_delay_ms=500)["game"]["id"]
    service.move(gid, "e2e4", ply=0)
    clock.advance(1)
    assert wait_until(lambda: service._games[gid].think_ms is not None)
    state = service.state(gid)
    assert state["game"]["thinking"] and ucis(state) == ["e2e4"]  # held back, still the opponent's turn
    service.premove(gid, "g1f3", ply=1)
    clock.advance(0.5)  # the hold ends: the reply and the pre-move land together
    assert wait_until(lambda: len(service._games[gid].board.move_stack) >= 3, timeout=5)
    white, black, running = times(service, gid)
    assert white == 60_000 and black == 60_000 - 1_500 and running == "black"
    with pytest.raises(GameError):
        service.premove(gid, None, reply_delay_ms=250)  # only the offered delays are accepted
    service.premove(gid, None, reply_delay_ms=0)

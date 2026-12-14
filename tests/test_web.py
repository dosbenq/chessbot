"""Tests for the play interface: the game API (no HTTP) and a few HTTP round trips."""

from __future__ import annotations

import json
import random
import threading
import urllib.error
import urllib.request

import chess
import chess.pgn
import pytest

from chessbot.web.game import BuiltinLookahead, PlayError, PlayService, Preset, PresetError, resolve_presets
from chessbot.web.server import serve_in_thread


class Scripted:
    """Plays a fixed list of UCI moves; falls back to the first legal move."""

    def __init__(self, moves=(), name="scripted"):
        self.name = name
        self.moves = list(moves)
        self.calls = 0

    def new_game(self):
        self.calls = 0

    def choose_move(self, board):
        self.calls += 1
        while self.moves:
            move = chess.Move.from_uci(self.moves.pop(0))
            if move in board.legal_moves:
                return move
        return next(iter(board.legal_moves))


class Gate:
    """Blocks inside choose_move until released, so tests can act while the bot 'thinks'."""

    def __init__(self, move):
        self.name = "gate"
        self.move = chess.Move.from_uci(move)
        self.entered = threading.Event()
        self.release = threading.Event()
        self.used = False

    def new_game(self):
        pass

    def choose_move(self, board):
        self.entered.set()
        assert self.release.wait(10)
        if self.used:  # later turns: just play something legal
            return next(iter(board.legal_moves))
        self.used = True
        return self.move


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


def make(player, tmp_path=None, **kwargs):
    preset = Preset("p", "Test bot", "test:bot", player)
    return PlayService([preset], games_dir=tmp_path, **kwargs)


def play(service, uci):
    state = service.move(uci)
    service.wait_idle()
    return service.state()


def test_new_game_each_colour(tmp_path):
    for color in ("white", "black"):
        service = make(Scripted(["e2e4"]), tmp_path)
        state = service.new_game(color, "p")
        service.wait_idle()
        state = service.state()["game"]
        assert state["human"] == color
        if color == "white":
            assert state["your_turn"] and state["ply"] == 0
            assert state["legal"]["e2"] == ["e3", "e4"]
        else:  # the bot opens
            assert state["ply"] == 1 and state["moves"][0]["san"] == "e4"
            assert state["your_turn"] and "e7" in state["legal"]


def test_new_game_random_uses_rng_and_validates():
    service = make(Scripted(), rng=random.Random(1))
    assert service.new_game("random")["game"]["human"] in ("white", "black")
    with pytest.raises(PlayError):
        service.new_game("purple")
    with pytest.raises(PlayError) as err:
        service.new_game("white", "nope")
    assert err.value.code == "unknown_preset"


def test_legal_move_and_bot_reply():
    service = make(Scripted(["e7e5"]))
    service.new_game("white", "p")
    state = play(service, "e2e4")["game"]
    assert [m["uci"] for m in state["moves"]] == ["e2e4", "e7e5"]
    assert state["your_turn"] and not state["thinking"]
    assert state["last_move"] == "e7e5"
    assert len(state["positions"]) == 3


def test_illegal_move_out_of_turn_and_malformed():
    service = make(Scripted())
    service.new_game("white", "p")
    for bad, code in [("e2e5", "illegal_move"), ("e7e5", "illegal_move"), ("zz", "bad_request"),
                      ("e2e4x", "bad_request"), ("0000", "illegal_move")]:
        with pytest.raises(PlayError) as err:
            service.move(bad)
        assert err.value.code == code
    with pytest.raises(PlayError):
        service.move(None)  # type: ignore[arg-type]
    assert service.state()["game"]["ply"] == 0  # nothing changed

    gate = Gate("e7e5")
    service = make(gate)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    with pytest.raises(PlayError) as err:
        service.move("d2d4")  # bot's turn
    assert err.value.code == "not_your_turn"
    gate.release.set()
    service.wait_idle()


def test_stale_ply_is_rejected():
    service = make(Scripted())
    service.new_game("white", "p")
    with pytest.raises(PlayError) as err:
        service.move("e2e4", ply=3)
    assert err.value.code == "stale_position"


def test_promotion_requires_a_piece_and_works():
    service = make(Scripted(["h8g8"]))
    service.new_game("white", "p")
    with service._lock:  # set up a position (white to move, pawn on a7)
        game = service._game
        game.board = chess.Board("7k/P7/8/8/8/8/8/4K3 w - - 0 1")
        game.sans, game.positions = [], [game.board.fen()]
    state = service.state()["game"]
    assert state["promotions"] == ["a7a8"]
    with pytest.raises(PlayError) as err:
        service.move("a7a8")
    assert err.value.code == "promotion_required"
    state = play(service, "a7a8n")["game"]
    assert state["moves"][0]["san"].startswith("a8=N")
    assert chess.Board(state["fen"]).piece_at(chess.A8).piece_type == chess.KNIGHT


def test_castling_by_moving_the_king_two_squares():
    service = make(Scripted(["e7e5", "b8c6", "g8f6"]))
    service.new_game("white", "p")
    for uci in ("e2e4", "g1f3", "f1c4"):
        play(service, uci)
    legal = service.state()["game"]["legal"]
    assert "g1" in legal["e1"]
    state = play(service, "e1g1")["game"]
    board = chess.Board(state["fen"])
    assert board.piece_at(chess.G1).piece_type == chess.KING
    assert board.piece_at(chess.F1).piece_type == chess.ROOK
    assert "O-O" in [m["san"] for m in state["moves"]]


def test_en_passant():
    service = make(Scripted(["a7a6", "a6a5", "d7d5"]))
    service.new_game("white", "p")
    for uci in ("e2e4", "e4e5"):
        play(service, uci)
    # bot played a6, a5 so far; now d7d5 is the bot's reply to our next move
    play(service, "h2h3")
    legal = service.state()["game"]["legal"]
    assert "d6" in legal["e5"]
    state = play(service, "e5d6")["game"]
    board = chess.Board(state["fen"])
    assert board.piece_at(chess.D5) is None  # the captured pawn is gone
    assert "exd6" in [m["san"] for m in state["moves"]]


def test_takeback_undoes_player_move_and_bot_reply():
    service = make(Scripted(["e7e5", "b8c6"]))
    service.new_game("white", "p")
    play(service, "e2e4")
    play(service, "g1f3")
    state = service.takeback()["game"]
    assert [m["uci"] for m in state["moves"]] == ["e2e4", "e7e5"]
    assert state["your_turn"] and state["can_takeback"]
    state = service.takeback()["game"]
    assert state["ply"] == 0 and not state["can_takeback"]
    with pytest.raises(PlayError) as err:
        service.takeback()
    assert err.value.code == "nothing_to_take_back"


def test_takeback_as_black_keeps_the_bots_first_move():
    service = make(Scripted(["e2e4", "g1f3"]))
    service.new_game("black", "p")
    service.wait_idle()
    play(service, "e7e5")
    state = service.takeback()["game"]
    assert [m["uci"] for m in state["moves"]] == ["e2e4"]
    assert not state["can_takeback"]


def test_takeback_while_bot_thinks_discards_its_reply():
    gate = Gate("e7e5")
    service = make(gate)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    state = service.takeback()["game"]
    assert state["ply"] == 0 and state["your_turn"] and not state["thinking"]
    gate.release.set()
    service.wait_idle()
    import time
    time.sleep(0.2)  # the stale reply must not appear
    assert service.state()["game"]["ply"] == 0


def test_resign_ends_game_and_is_saved(tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    state = service.resign()["game"]
    assert state["status"]["over"] and state["status"]["reason"] == "resignation"
    assert state["status"]["result"] == "0-1" and state["status"]["winner"] == "bot"
    with pytest.raises(PlayError):
        service.move("e2e4")
    with pytest.raises(PlayError) as err:
        service.resign()
    assert err.value.code == "game_over"
    with pytest.raises(PlayError):
        service.takeback()
    text = (tmp_path / "games.pgn").read_text()
    assert '[Result "0-1"]' in text and '[Opponent "test:bot"]' in text and '[HumanColor "white"]' in text
    assert text.count("[Event") == 1


def test_checkmate_is_detected_and_explained(tmp_path):
    service = make(Scripted(["e7e5", "d8h4"]), tmp_path)  # fool's mate against us
    service.new_game("white", "p")
    play(service, "f2f3")
    state = play(service, "g2g4")["game"]
    status = state["status"]
    assert status["over"] and status["reason"] == "checkmate" and status["winner"] == "bot"
    assert status["result"] == "0-1" and "Checkmate" in status["text"]
    assert state["check"] == "e1"
    assert state["legal"] == {} and not state["your_turn"]


@pytest.mark.parametrize(
    "fen,reason",
    [
        ("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "stalemate"),
        ("7k/8/8/8/8/8/8/K7 w - - 0 1", "insufficient_material"),
        ("7k/8/8/8/8/8/R7/K7 w - - 100 80", "fifty_move_rule"),
    ],
)
def test_draw_detection(fen, reason, tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    with service._lock:
        game = service._game
        game.board = chess.Board(fen)
        game.positions = [game.board.fen()]
        game.sans = []
        service._after_change(game)
    status = service.state()["game"]["status"]
    assert status["over"] and status["reason"] == reason and status["result"] == "1/2-1/2"
    assert "Draw" in status["text"]


def test_threefold_repetition_ends_exactly_when_it_happens(tmp_path):
    service = make(Scripted(["g8f6", "f6g8", "g8f6", "f6g8"]), tmp_path)
    service.new_game("white", "p")
    plies = []
    for uci in ("g1f3", "f3g1", "g1f3", "f3g1", "g1f3"):
        state = play(service, uci)["game"]
        plies.append((state["ply"], state["status"]["over"]))
        if state["status"]["over"]:
            break
    # start position occurred at ply 0, 4 and 8: the draw happens on ply 8 (the bot's 4th reply)
    assert plies[:3] == [(2, False), (4, False), (6, False)]
    assert plies[3] == (8, True) and len(plies) == 4
    state = service.state()["game"]
    assert state["ply"] == 8 and state["status"]["reason"] == "repetition" and state["status"]["result"] == "1/2-1/2"
    text = (tmp_path / "games.pgn").read_text()
    assert '[Result "1/2-1/2"]' in text and '[Termination "repetition"]' in text


def test_a_possible_but_unplayed_repetition_is_not_a_draw():
    # Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1: the position after 7.Ng1 has occurred only twice.
    # The bot could repeat a third time on its next move, but that has not happened.
    gate = Gate("g8f6")
    service = make(gate)
    service.new_game("white", "p")
    service.move("g1f3")
    gate.entered.wait(5)
    gate.release.set()
    service.wait_idle()
    for uci in ("f3g1", "g1f3"):
        play(service, uci)  # the Gate falls back to the first legal move for the bot
    state = service.state()["game"]
    assert not state["status"]["over"]
    # direct check of the rule on a prepared position: second occurrence is not a draw
    board = chess.Board()
    for uci in ("g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1"):
        board.push_uci(uci)
    from chessbot.web.game import _outcome
    assert board.is_repetition(2) and not board.is_repetition(3)
    assert _outcome(board) is None
    assert board.outcome(claim_draw=True) is not None  # what the old code would have declared
    board.push_uci("f6g8")
    assert _outcome(board).termination == chess.Termination.THREEFOLD_REPETITION


@pytest.mark.parametrize("clock,over", [(98, False), (99, False), (100, True)])
def test_fifty_move_rule_only_at_clock_100(clock, over, tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    setup_position(service, f"7k/8/8/8/8/8/R7/K7 w - - {clock} 80")
    with service._lock:
        service._after_change(service._game)
    status = service.state()["game"]["status"]
    assert status["over"] is over
    if over:
        assert status["reason"] == "fifty_move_rule" and status["result"] == "1/2-1/2"
        assert '[Termination "fifty_move_rule"]' in (tmp_path / "games.pgn").read_text()


def test_halfmove_clock_99_move_does_not_end_the_game():
    service = make(Scripted(["h8g8"]))
    service.new_game("white", "p")
    setup_position(service, "7k/8/8/8/8/8/R7/K7 w - - 98 80")
    state = play(service, "a2b2")["game"]  # clock reaches 99 then 100 after the bot's reply
    assert state["status"]["over"] and state["ply"] == 2  # ended only once the clock really hit 100


def test_resigning_before_moving_is_abandoned_not_scored(tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    status = service.resign()["game"]["status"]
    assert status["over"] and status["reason"] == "abandoned"
    assert not (tmp_path / "games.pgn").exists()
    assert service.score("p")["games"] == 0


def setup_position(service, fen):
    with service._lock:
        game = service._game
        game.board = chess.Board(fen)
        game.sans, game.positions = [], [game.board.fen()]
        game.premove = None
        service._bump()


def wait_until(service, predicate, timeout=5.0):
    import time

    end = time.time() + timeout
    while time.time() < end:
        game = service.state()["game"]
        if predicate(game):
            return game
        time.sleep(0.01)
    raise AssertionError("condition not reached; state: " + json.dumps(service.state()["game"]["moves"]))


def test_premove_is_played_when_legal_after_the_reply():
    gate = Gate("e7e5")
    service = make(gate)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    state = service.state()["game"]
    assert state["thinking"] and state["legal"] == {}
    assert "d4" in state["premove_targets"]["d2"]
    service.premove("g1f3")
    assert service.state()["game"]["premove"] == "g1f3"
    service.premove("b1c3")  # entering another one replaces it
    assert service.state()["game"]["premove"] == "b1c3"
    gate.release.set()
    state = wait_until(service, lambda g: g["event"] is not None)
    assert [m["uci"] for m in state["moves"]][:3] == ["e2e4", "e7e5", "b1c3"]
    assert state["event"]["kind"] == "premove_played" and state["premove"] is None


def test_premove_can_be_cancelled():
    gate = Gate("e7e5")
    service = make(gate)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    service.premove("g1f3")
    assert service.premove(None)["game"]["premove"] is None
    gate.release.set()
    state = wait_until(service, lambda g: g["ply"] == 2)
    assert state["event"] is None and state["your_turn"] is True


def test_premove_is_discarded_when_the_reply_makes_it_illegal():
    gate = Gate("a8a1")
    service = make(gate)
    service.new_game("white", "p")
    setup_position(service, "r3k3/8/8/8/8/8/8/B3K3 w - - 0 1")
    service.move("e1d2")
    gate.entered.wait(5)
    service.premove("a1b2")  # but the rook is about to capture that bishop
    gate.release.set()
    state = wait_until(service, lambda g: g["event"] is not None)
    assert state["event"] == {"seq": 1, "kind": "premove_discarded", "uci": "a1b2"}
    assert state["premove"] is None and state["your_turn"]
    assert state["ply"] == 2


def test_premove_promotion_defaults_to_queen():
    gate = Gate("e8d8")
    service = make(gate)
    service.new_game("white", "p")
    setup_position(service, "4k3/P7/8/8/8/8/8/4K3 w - - 0 1")
    service.move("e1d1")
    gate.entered.wait(5)
    assert service.state()["game"]["premove_promotions"] == ["a7a8", "a7b8"]
    service.premove("a7a8")
    assert service.state()["game"]["premove"] == "a7a8q"
    gate.release.set()
    state = wait_until(service, lambda g: g["event"] is not None)
    assert state["event"]["kind"] == "premove_played"
    assert chess.Board(state["fen"]).piece_at(chess.A8).piece_type == chess.QUEEN


def test_premove_rejections():
    service = make(Scripted())
    service.new_game("white", "p")
    with pytest.raises(PlayError) as err:
        service.premove("e2e4")  # it is our turn: not a premove
    assert err.value.code == "not_premove_time"

    gate = Gate("e7e5")
    service = make(gate)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    with pytest.raises(PlayError) as err:
        service.premove("a1b2")  # a rook does not move like that
    assert err.value.code == "illegal_premove"
    with pytest.raises(PlayError) as err:
        service.premove("e7e6")  # opponent's piece
    assert err.value.code == "illegal_premove"
    with pytest.raises(PlayError) as err:
        service.premove("d2d4", ply=0)
    assert err.value.code == "stale_position"
    gate.release.set()
    service.wait_idle()


def test_opponent_exception_stops_the_game():
    service = make(Crashing())
    service.new_game("black", "p")
    service.wait_idle()
    game = service.state()["game"]
    assert game["status"]["over"] and game["status"]["reason"] == "opponent_error"
    assert "boom" in game["status"]["text"]
    assert not game["thinking"]


def test_opponent_illegal_move_stops_the_game_and_allows_takeback(tmp_path):
    cheat = Cheating()
    service = make(cheat, tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    game = service.state()["game"]
    assert game["status"]["reason"] == "opponent_error" and "illegal move" in game["status"]["text"]
    assert game["ply"] == 1 and game["legal"] == {}
    assert not (tmp_path / "games.pgn").exists()  # an aborted game is not scored
    assert game["can_takeback"]
    game = service.takeback()["game"]
    assert game["status"]["over"] is False and game["ply"] == 0 and game["your_turn"]


def test_finished_game_saved_as_pgn_and_score_summary(tmp_path):
    def finish(color, script, moves):
        service = make(Scripted(script), tmp_path)
        service.new_game(color, "p")
        service.wait_idle()
        for uci in moves:
            play(service, uci)
        return service

    finish("white", ["e7e5", "d8h4"], ["f2f3", "g2g4"])  # loss as white
    finish("black", ["f2f3", "g2g4"], ["e7e5", "d8h4"])  # win as black (bot plays f3, g4)
    resigning = finish("white", [], ["e2e4"])
    resigning.resign()  # loss by resignation
    stale = make(Scripted(), tmp_path)
    stale.new_game("white", "p")  # unfinished: must not count
    service = make(Scripted(), tmp_path / "other")  # the score is per directory
    assert service.score("p")["games"] == 0

    summary = make(Scripted(), tmp_path).score("p")
    assert (summary["wins"], summary["draws"], summary["losses"], summary["games"]) == (1, 0, 2, 3)
    with open(tmp_path / "games.pgn") as handle:
        games = []
        while (game := chess.pgn.read_game(handle)) is not None:
            games.append(game)
    assert len(games) == 3
    first = games[0]
    assert first.headers["Opponent"] == "test:bot" and first.headers["HumanColor"] == "white"
    assert first.headers["Result"] == "0-1" and first.headers["Termination"] == "checkmate"
    assert first.headers["Date"] and first.headers["White"] == "You"
    assert games[1].headers["Black"] == "You" and games[1].headers["Result"] == "0-1"


def test_score_counts_draws_and_other_opponents(tmp_path):
    (tmp_path / "games.pgn").write_text(
        '[Opponent "test:bot"]\n[HumanColor "black"]\n[Result "1/2-1/2"]\n\n1/2-1/2\n\n'
        '[Opponent "other"]\n[HumanColor "black"]\n[Result "0-1"]\n\n0-1\n\n'
        '[Opponent "test:bot"]\n[HumanColor "black"]\n[Result "0-1"]\n\n0-1\n\n'
    )
    score = make(Scripted(), tmp_path).score("p")
    assert (score["wins"], score["draws"], score["losses"]) == (1, 1, 0)


def test_game_in_progress_resumes_after_restart(tmp_path):
    service = make(Scripted(["e7e5"]), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    before = service.state()["game"]
    again = make(Scripted(), tmp_path).state()["game"]
    assert again["id"] == before["id"] and again["fen"] == before["fen"] and again["human"] == "white"
    assert [m["uci"] for m in again["moves"]] == ["e2e4", "e7e5"]


def test_presets_and_spec_errors():
    presets = resolve_presets(["builtin"], think_delay=0)
    assert [p.id for p in presets] == ["builtin:random", "builtin:greedy", "builtin:lookahead"]
    with pytest.raises(PresetError):
        resolve_presets(["builtin:nonsense"])
    with pytest.raises(PresetError):
        resolve_presets([])
    with pytest.raises(PresetError) as err:
        resolve_presets(["definitely-not-a-spec:x=1"])
    assert "definitely-not-a-spec" in str(err.value)


def test_serve_defaults_offer_labelled_neural_presets(monkeypatch, tmp_path):
    from scripts import serve

    seen = []
    monkeypatch.setattr(serve, "run", lambda service, **kwargs: seen.append(service.config()))
    assert serve.main(["--games-dir", str(tmp_path)]) == 0
    presets = seen.pop()["presets"]
    assert [p["id"] for p in presets[:3]] == [
        "builtin:random", "builtin:greedy", "builtin:lookahead"
    ]
    engines = presets[3:]
    assert {p["spec"] for p in engines} == {
        "engine:nodes=5000,eval=hce",
        "engine:nodes=2500,eval=nn",
        "engine:nodes=5000,eval=nn",
    }
    assert all("hand-written" in p["label"] for p in engines if "eval=hce" in p["id"])
    assert all("neural" in p["label"] for p in engines if "eval=nn" in p["id"])

    assert serve.main(["--player", "engine:depth=2", "--games-dir", str(tmp_path)]) == 0
    assert seen.pop()["presets"] == [{
        "id": "engine:depth=2", "label": "engine:depth=2", "spec": "engine:depth=2"
    }]


@pytest.mark.parametrize("corrupt", [False, True])
def test_serve_reports_bad_network_weights(monkeypatch, tmp_path, capsys, corrupt):
    from chessbot.nn import infer
    from scripts import serve

    weights = tmp_path / "broken.npz"
    if corrupt:
        weights.write_bytes(b"not an npz file")
    monkeypatch.setattr(infer, "DEFAULT_WEIGHTS", weights)
    monkeypatch.setattr(serve, "run", lambda *args, **kwargs: pytest.fail("server should not start"))
    assert serve.main(["--player", "engine:nodes=100,eval=nn", "--games-dir", str(tmp_path)]) == 2
    error = capsys.readouterr().err
    assert "engine:nodes=100,eval=nn" in error and "broken.npz" in error


def test_builtin_opponents_always_return_legal_moves():
    for preset in resolve_presets(["builtin"], think_delay=0):
        for seed in range(3):
            board = chess.Board()
            rng = random.Random(seed)
            preset.player.new_game()
            for _ in range(30):
                if board.is_game_over():
                    break
                if board.turn:
                    move = preset.player.choose_move(board)
                    assert move in board.legal_moves, (preset.id, move)
                else:
                    move = rng.choice(list(board.legal_moves))
                board.push(move)
    assert BuiltinLookahead(seed=0).choose_move(chess.Board("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1")).uci() == "a1a8"


def test_pgn_in_state_is_complete():
    service = make(Scripted(["e7e5"]))
    service.new_game("white", "p")
    pgn = play(service, "e2e4")["game"]["pgn"]
    assert "1. e4 e5" in pgn and '[Result "*"]' in pgn


# ------------------------------------------------------------------ HTTP layer


@pytest.fixture
def http(tmp_path):
    service = make(Scripted(["e7e5"]), tmp_path)
    server, thread = serve_in_thread(service)
    yield server, service
    server.shutdown()
    server.server_close()


def call(server, method, path, body=None, headers=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    hdrs = {"Content-Type": "application/json"} if method == "POST" else {}
    hdrs.update(headers or {})
    req = urllib.request.Request(server.address.rstrip("/") + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read(), resp.headers
    except urllib.error.HTTPError as err:
        return err.code, err.read(), err.headers


def test_http_flow(http):
    server, service = http
    assert server.server_address[0] == "127.0.0.1"
    status, body, headers = call(server, "GET", "/")
    assert status == 200 and b"<html" in body and "text/html" in headers["Content-Type"]
    assert call(server, "GET", "/js/app.js")[0] == 200
    status, body, _ = call(server, "GET", "/api/config")
    assert json.loads(body)["presets"][0]["id"] == "p"
    status, body, _ = call(server, "POST", "/api/new", {"color": "white", "preset": "p"})
    assert status == 200 and json.loads(body)["game"]["human"] == "white"
    status, body, _ = call(server, "POST", "/api/move", {"uci": "e2e4", "ply": 0})
    assert status == 200
    service.wait_idle()
    status, body, _ = call(server, "GET", "/api/state")
    state = json.loads(body)
    assert state["game"]["ply"] == 2
    # long poll returns immediately when the version is already newer, and times out otherwise
    status, body, _ = call(server, "GET", "/api/state?since=0&wait=1")
    assert json.loads(body)["version"] == state["version"]
    status, body, _ = call(server, "GET", f"/api/state?since={state['version']}&wait=0.2")
    assert json.loads(body)["version"] == state["version"]
    status, body, _ = call(server, "GET", "/api/score?preset=p")
    assert json.loads(body)["games"] == 0


def test_http_errors_carry_the_true_state(http):
    server, _ = http
    call(server, "POST", "/api/new", {"color": "white", "preset": "p"})
    status, body, _ = call(server, "POST", "/api/move", {"uci": "e2e5"})
    payload = json.loads(body)
    assert status == 422 and payload["error"]["code"] == "illegal_move"
    assert payload["state"]["game"]["ply"] == 0
    assert call(server, "POST", "/api/move", raw=b"{not json")[0] == 400
    assert call(server, "POST", "/api/move", raw=b"[1]")[0] == 400
    assert call(server, "POST", "/api/move", {"uci": 5})[0] == 400
    assert call(server, "POST", "/api/move", {})[0] == 400
    assert call(server, "POST", "/api/move", {"uci": "e2e4", "ply": "x"})[0] == 400
    assert call(server, "POST", "/api/move", raw=b"x" * 20000)[0] == 413
    assert call(server, "POST", "/api/move", {"uci": "e2e4"}, headers={"Content-Type": "text/plain"})[0] == 415
    assert call(server, "POST", "/api/nothing", {})[0] == 404
    assert call(server, "GET", "/api/state?since=abc")[0] == 400
    assert call(server, "GET", "/../game.py")[0] == 404
    assert call(server, "GET", "/%2e%2e/game.py")[0] == 404
    assert call(server, "POST", "/api/resign", {}, headers={"Origin": "http://evil.example"})[0] == 403
    assert call(server, "GET", "/api/state", headers={"Host": "evil.example"})[0] == 403


def test_arena_specs_resolve_lazily_and_fail_clearly(monkeypatch):
    presets = resolve_presets(["greedy", "random:seed=3"])
    assert [p.id for p in presets] == ["greedy", "random:seed=3"]
    service = PlayService(presets)
    service.new_game("white", "greedy")
    service.move("e2e4")
    service.wait_idle()
    assert service.state()["game"]["ply"] == 2  # the arena's own player answered
    with pytest.raises(PresetError):
        resolve_presets(["nonsense:depth=1"])
    # without the arena module the failure names the spec and never falls back to another opponent
    monkeypatch.setitem(__import__("sys").modules, "chessbot.arena", None)
    with pytest.raises(PresetError) as err:
        resolve_presets(["greedy"])
    assert "greedy" in str(err.value) and "builtin" in str(err.value)


def test_premove_targets_follow_geometry_so_recaptures_can_be_premoved():
    gate = Gate("a8a7")
    service = make(gate)
    service.new_game("white", "p")
    setup_position(service, "r3k3/8/8/8/8/2N5/1P6/R3K3 w Q - 0 1")
    service.move("c3b5")
    gate.entered.wait(5)
    targets = service.state()["game"]["premove_targets"]
    assert "b1" in targets["a1"] and "a8" in targets["a1"]  # through and onto own pieces' squares
    assert "a3" in targets["b2"] and "c3" in targets["b2"] and "b4" in targets["b2"]  # pawn captures, even onto empty squares
    assert "c1" in targets["e1"]  # castling is offered while the right exists
    assert "a1" not in targets["b2"] and "b3" in targets["b2"]
    service.premove("b2c3")  # pawn capture onto an (at present) empty square
    assert service.state()["game"]["premove"] == "b2c3"
    gate.release.set()
    wait_until(service, lambda g: g["event"] is not None)
    assert service.state()["game"]["event"]["kind"] == "premove_discarded"  # nothing to capture, so it is dropped


# ---------------------------------------------------------------- issue 26


class HangOnce:
    """The first call never returns (until released); later calls play the first legal move.

    Copyable, like a real engine: a copy is a different object that does not hang.
    """

    name = "hang"
    copies = 0

    def __init__(self, hangs=True):
        self.entered = threading.Event()
        self.release = threading.Event()
        self.hangs = hangs
        self.calls = 0

    def __deepcopy__(self, memo):
        type(self).copies += 1
        return HangOnce(hangs=False)

    def new_game(self):
        pass

    def choose_move(self, board):
        self.calls += 1
        if self.hangs:
            self.entered.set()
            self.release.wait(30)
        return next(iter(board.legal_moves))


class HangOnceUncopyable(HangOnce):
    def __deepcopy__(self, memo):
        raise TypeError("cannot copy")


def test_opponent_that_never_answers_stops_the_game_with_a_message():
    bot = HangOnce()
    service = make(bot, opponent_timeout=0.2)
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(5)
    game = service.state()["game"]
    bot.release.set()
    assert game["status"]["over"] and game["status"]["reason"] == "opponent_error"
    assert "did not answer" in game["status"]["text"] and "take back" in game["status"]["text"]
    assert not game["thinking"] and game["can_takeback"]


def test_takeback_after_a_hung_call_is_not_delayed_by_it():
    bot = HangOnce()
    service = make(bot)  # the default limit is far away: the hang is still running
    service.new_game("white", "p")
    service.move("e2e4")
    assert bot.entered.wait(5)
    service.takeback()
    service.move("d2d4")
    assert service.wait_idle(3), "the forgotten call still holds the opponent"
    assert service.state()["game"]["ply"] == 2
    bot.release.set()


def test_the_next_call_runs_on_a_copy_not_beside_the_forgotten_one():
    bot = HangOnce()
    service = make(bot)
    before = HangOnce.copies  # the idle template was taken when the preset was built
    service.new_game("white", "p")
    service.move("e2e4")
    assert bot.entered.wait(5)
    service.takeback()
    preset = service.presets["p"]
    assert HangOnce.copies == before + 1 and preset.player is not bot
    service.move("d2d4")
    assert service.wait_idle(3)
    assert bot.calls == 1 and preset.player.calls == 1  # the stale call and the new one are in different players
    bot.release.set()


def test_new_game_after_a_timed_out_call_gets_replies():
    bot = HangOnce()
    service = make(bot, opponent_timeout=1.0)
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    assert service.state()["game"]["status"]["reason"] == "opponent_error"
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    game = service.state()["game"]
    bot.release.set()
    assert game["ply"] == 2 and not game["status"]["over"]


def test_resign_and_new_game_forget_a_hung_call():
    bot = HangOnce()
    service = make(bot)
    service.new_game("white", "p")
    service.move("e2e4")
    assert bot.entered.wait(5)
    service.resign()
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(3), "the forgotten call still holds the opponent"
    bot.release.set()


def test_an_uncopyable_opponent_is_never_used_twice_at_once_and_the_watchdog_still_reports():
    bot = HangOnceUncopyable()
    service = make(bot, opponent_timeout=0.5)
    service.new_game("white", "p")
    service.move("e2e4")
    assert bot.entered.wait(5)
    service.takeback()
    service.move("d2d4")
    assert service.wait_idle(10)
    game = service.state()["game"]
    bot.release.set()
    assert bot.calls == 1  # the second request never reached the player while the first was running
    assert game["status"]["reason"] == "opponent_error" and "did not answer" in game["status"]["text"]


def test_serve_has_an_opponent_timeout_flag(monkeypatch, tmp_path):
    from scripts import serve

    seen = []
    monkeypatch.setattr(serve, "run", lambda service, **kwargs: seen.append(service.opponent_timeout))
    assert serve.main(["--player", "builtin:random", "--games-dir", str(tmp_path)]) == 0
    assert serve.main(["--player", "builtin:random", "--games-dir", str(tmp_path), "--opponent-timeout", "12"]) == 0
    assert serve.main(["--player", "builtin:random", "--games-dir", str(tmp_path), "--opponent-timeout", "0"]) == 0
    assert seen == [60.0, 12.0, None]


# ---------------------------------------------------------------- issue 27


def read_games(tmp_path):
    path = tmp_path / "games.pgn"
    if not path.exists():
        return []
    games = []
    with path.open() as handle:
        while (game := chess.pgn.read_game(handle)) is not None:
            games.append(game)
    return games


@pytest.mark.parametrize("color", ["white", "black"])
def test_abandoning_a_game_you_have_moved_in_counts_as_a_loss(tmp_path, color):
    service = make(Scripted(), tmp_path)
    service.new_game(color, "p")
    service.wait_idle()
    legal = service.state()["game"]["legal"]
    origin = next(iter(legal))
    play(service, origin + legal[origin][0])
    service.new_game(color, "p")
    games = read_games(tmp_path)
    assert len(games) == 1
    headers = games[0].headers
    assert headers["Termination"] == "abandoned"
    assert headers["Result"] == ("0-1" if color == "white" else "1-0")
    assert headers["HumanColor"] == color
    score = service.score("p")
    assert (score["wins"], score["draws"], score["losses"]) == (0, 0, 1)


@pytest.mark.parametrize("color", ["white", "black"])
def test_abandoning_a_game_with_no_move_of_yours_is_not_counted(tmp_path, color):
    service = make(Scripted(), tmp_path)
    service.new_game(color, "p")  # as black the bot has already opened
    service.wait_idle()
    service.new_game(color, "p")
    assert read_games(tmp_path) == [] and service.score("p")["games"] == 0


def test_abandoning_after_taking_back_to_the_start_is_not_counted(tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    service.takeback()
    service.new_game("white", "p")
    assert read_games(tmp_path) == []


def test_a_stopped_opponent_game_is_not_scored_when_replaced(tmp_path):
    service = make(Cheating(), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    service.new_game("white", "p")
    assert read_games(tmp_path) == []


def test_a_finished_game_is_not_saved_twice_when_replaced(tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    service.resign()
    service.new_game("white", "p")
    assert len(read_games(tmp_path)) == 1


def test_abandoning_while_the_bot_thinks_counts_and_forgets_its_reply(tmp_path):
    gate = Gate("e7e5")
    service = make(gate, tmp_path)
    service.new_game("white", "p")
    service.move("e2e4")
    gate.entered.wait(5)
    service.new_game("white", "p")
    gate.release.set()
    assert [g.headers["Termination"] for g in read_games(tmp_path)] == ["abandoned"]
    assert service.score("p")["losses"] == 1


# ---------------------------------------------------------------- issue 28


@pytest.mark.parametrize("color", ["white", "black"])
def test_resigning_before_your_first_move_does_not_announce_a_winner(tmp_path, color):
    service = make(Scripted(), tmp_path)
    service.new_game(color, "p")
    service.wait_idle()
    status = service.resign()["game"]["status"]
    assert status["over"] and status["reason"] == "abandoned"
    assert status["winner"] is None and status["result"] == "*"
    assert "wins" not in status["text"] and "abandoned" in status["text"].lower()
    assert "not" in status["text"] and "score" in status["text"]


def test_resigning_after_a_move_still_names_the_winner(tmp_path):
    service = make(Scripted(), tmp_path)
    service.new_game("white", "p")
    play(service, "e2e4")
    status = service.resign()["game"]["status"]
    assert status["winner"] == "bot" and "resigned" in status["text"]


def test_opponent_error_text_ends_with_what_to_do_next():
    service = make(Crashing())
    service.new_game("black", "p")
    service.wait_idle()
    text = service.state()["game"]["status"]["text"]
    assert text.endswith("you can take back your last move or start a new game.")


def test_status_text_is_never_clipped_or_left_to_a_tooltip():
    from pathlib import Path

    static = Path(__file__).resolve().parents[1] / "chessbot" / "web" / "static"
    assert "line-clamp" not in (static / "style.css").read_text()
    assert "small.title" not in (static / "js" / "app.js").read_text()


# ------------------------------------------- forgetting a call in a real player


class NeverReturns:
    """The first call made by any copy sleeps far longer than any test.

    Like an engine with a big table, it can be copied when idle but not while a call is running.
    """

    name = "never"
    hung = False

    def __init__(self):
        self.calls = 0
        self.busy = False

    def __getstate__(self):
        if self.busy:
            raise RuntimeError("changed size during iteration")
        return self.__dict__

    def new_game(self):
        pass

    def choose_move(self, board):
        self.calls += 1
        if not NeverReturns.hung:
            NeverReturns.hung = True
            self.busy = True
            threading.Event().wait(60)
        return next(iter(board.legal_moves))


def test_a_real_engine_mid_search_is_forgotten_and_the_next_game_is_answered():
    from chessbot.engine import EnginePlayer

    big = EnginePlayer(nodes=50_000_000, name="big")  # still searching when the watchdog fires
    service = make(big, opponent_timeout=1.0)
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    assert service.state()["game"]["status"]["reason"] == "opponent_error"
    assert len(big._searcher.tt) > 0  # it really was mid-search, with a table to copy
    preset = service.presets["p"]
    assert preset.player is not big
    preset.player.nodes = 200  # the replacement is a normal engine: give it a small budget
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    game = service.state()["game"]
    assert game["ply"] == 2 and not game["status"]["over"]


def test_an_opponent_that_never_returns_does_not_spoil_the_next_game():
    NeverReturns.hung = False
    service = make(NeverReturns(), opponent_timeout=1.0)
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    assert service.state()["game"]["status"]["reason"] == "opponent_error"
    service.new_game("white", "p")
    service.move("e2e4")
    assert service.wait_idle(10)
    game = service.state()["game"]
    assert game["ply"] == 2 and not game["status"]["over"]

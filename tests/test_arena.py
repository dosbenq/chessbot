"""Tests for the Elo arena.

They must pass without ``chessbot.engine`` existing, so they only use the
reference players and small test stubs.
"""

from __future__ import annotations

import json
import math
import random
import shlex
import subprocess
import sys
import textwrap
from pathlib import Path

import chess
import chess.engine
import chess.pgn
import pytest

from chessbot.arena import (
    GreedyPlayer,
    RandomPlayer,
    SpecError,
    UciPlayer,
    build_player,
    elo_difference,
    fit_ladder,
    get_openings,
    play_game,
    play_match,
    play_round_robin,
    select_openings,
)
from chessbot.arena import match as match_module
from chessbot.arena.elo import ELO_CAP, elo_to_score
from chessbot.player import Player

ROOT = Path(__file__).resolve().parents[1]


# --------------------------------------------------------------------------
# Test stubs
# --------------------------------------------------------------------------


class Scripted:
    """Plays a fixed list of UCI moves, then the first legal move."""

    def __init__(self, name: str, moves: list[str] = ()) -> None:
        self.name = name
        self._script = list(moves)
        self.new_game_calls = 0
        self._i = 0

    def new_game(self) -> None:
        self.new_game_calls += 1
        self._i = 0

    def choose_move(self, board: chess.Board) -> chess.Move:
        if self._i < len(self._script):
            move = chess.Move.from_uci(self._script[self._i])
            self._i += 1
            return move
        return sorted(board.legal_moves, key=lambda m: m.uci())[0]


class IllegalMover(Scripted):
    def choose_move(self, board: chess.Board) -> chess.Move:
        return chess.Move.from_uci("e2e5")  # never legal, from any position


class Crasher(Scripted):
    def choose_move(self, board: chess.Board):
        raise RuntimeError("boom")


class NotAMove(Scripted):
    def __init__(self, name: str, value) -> None:
        super().__init__(name)
        self.value = value

    def choose_move(self, board: chess.Board):
        return self.value


class BoardMutator(Scripted):
    """Plays the first legal move but first vandalises the board it was given."""

    def __init__(self, name: str) -> None:
        super().__init__(name)
        self.saw_boards: list[chess.Board] = []

    def choose_move(self, board: chess.Board) -> chess.Move:
        move = sorted(board.legal_moves, key=lambda m: m.uci())[0]
        self.saw_boards.append(board)
        board.push(move)
        board.push(sorted(board.legal_moves, key=lambda m: m.uci())[0])
        board.clear()  # wipes every piece from the copy
        return move


FOOLS_MATE_WHITE = ["f2f3", "g2g4"]
FOOLS_MATE_BLACK = ["e7e5", "d8h4"]


# --------------------------------------------------------------------------
# Elo maths
# --------------------------------------------------------------------------


def test_equal_scores_give_zero():
    est = elo_difference(30, 40, 30)
    assert est.elo == pytest.approx(0.0, abs=1e-9)
    assert est.low < 0 < est.high
    assert est.bound is None


def test_seventy_five_percent_is_about_191():
    est = elo_difference(50, 50, 0)  # 75% score
    assert est.score == pytest.approx(0.75)
    assert est.elo == pytest.approx(190.85, abs=0.1)
    est2 = elo_difference(75, 0, 25)
    assert est2.elo == pytest.approx(190.85, abs=0.1)
    assert elo_to_score(est.elo) == pytest.approx(0.75)


def test_interval_contains_estimate_and_shrinks_with_games():
    small = elo_difference(30, 40, 30)
    big = elo_difference(300, 400, 300)
    assert small.low <= small.elo <= small.high
    assert (big.high - big.low) < (small.high - small.low) / 2


def test_hundred_games_interval_is_roughly_plus_minus_70():
    est = elo_difference(35, 30, 35)
    half = (est.high - est.low) / 2
    assert 45 < half < 90


@pytest.mark.parametrize("wdl", [(100, 0, 0), (0, 0, 100), (1, 0, 0), (0, 0, 1), (200, 0, 0)])
def test_extreme_scores_are_bounds_not_infinity(wdl):
    est = elo_difference(*wdl)
    assert math.isfinite(est.score)
    assert est.bound in (">", "<")
    assert est.elo is None  # point estimate is unmeasured for a sweep
    json.dumps(est.to_dict(), allow_nan=False)  # would raise on inf/nan
    text = est.format()
    assert text.startswith(est.bound)
    # The measured limit is finite while the unmeasured tail stays open (None).
    if est.bound == ">":
        assert est.high is None
        assert est.low is not None and math.isfinite(est.low)
        assert est.games < 10 or est.low > 0
        assert "+inf)" in est.format_interval()
    else:
        assert est.low is None
        assert est.high is not None and math.isfinite(est.high)
        assert est.games < 10 or est.high < 0
        assert "(-inf," in est.format_interval()


def test_near_extreme_scores_stay_finite_and_monotone():
    est = elo_difference(199, 1, 0)
    sweep = elo_difference(200, 0, 0)
    assert est.bound is None
    assert est.low is not None and est.elo is not None and est.high is not None
    assert est.low < est.elo < est.high
    assert est.high > ELO_CAP
    assert est.low < sweep.low


def test_all_draws_and_no_games_do_not_crash_or_claim_certainty():
    est = elo_difference(0, 100, 0)
    assert est.elo == 0
    assert est.high - est.low > 2  # not a zero-width interval
    none = elo_difference(0, 0, 0)
    assert none.games == 0 and none.bound == "?" and none.low is None and none.high is None


def test_negative_counts_rejected():
    with pytest.raises(ValueError):
        elo_difference(-1, 0, 1)


def test_pair_interval_coverage_is_about_95_percent():
    rng = random.Random(12345)
    true_score = 0.55  # 30% draws: P(win)=0.4, P(draw)=0.3, P(loss)=0.3
    true_elo = 400 * math.log10(true_score / (1 - true_score))
    hits = 0
    trials = 1500
    for _ in range(trials):
        w = d = l = 0
        for _ in range(100):
            r = rng.random()
            if r < 0.4:
                w += 1
            elif r < 0.7:
                d += 1
            else:
                l += 1
        est = elo_difference(w, d, l)
        hits += est.low <= true_elo <= est.high
    assert 0.92 <= hits / trials <= 0.985


def _expected_counts(diff: float, n: int) -> tuple[int, int, int]:
    wins = round(n * elo_to_score(diff))
    return wins, 0, n - wins


def test_ladder_recovers_known_ratings_and_anchors_at_zero():
    truth = {"A": 0.0, "B": 100.0, "C": 300.0, "D": -150.0}
    names = list(truth)
    results = {}
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            results[(a, b)] = _expected_counts(truth[a] - truth[b], 4000)
    ratings = {r.name: r for r in fit_ladder(results, anchor="B")}
    assert ratings["B"].rating == 0.0
    assert ratings["B"].format_interval() == "anchor"
    for name, value in truth.items():
        assert ratings[name].rating == pytest.approx(value - truth["B"], abs=1.5)
        assert ratings[name].bound is None
        if name != "B":
            assert ratings[name].low < ratings[name].rating < ratings[name].high


def test_ladder_is_independent_of_pair_direction_and_order():
    r1 = {("A", "B"): (60, 20, 20), ("B", "C"): (55, 10, 35), ("A", "C"): (80, 10, 10)}
    r2 = {("C", "A"): (10, 10, 80), ("C", "B"): (35, 10, 55), ("B", "A"): (20, 20, 60)}
    f1 = {r.name: r.rating for r in fit_ladder(r1, "A")}
    f2 = {r.name: r.rating for r in fit_ladder(r2, "A")}
    for name in f1:
        assert f1[name] == pytest.approx(f2[name], abs=1e-6)


def test_ladder_with_two_players_matches_pairwise_formula():
    ratings = {r.name: r for r in fit_ladder({("A", "B"): (50, 50, 0)}, "B")}
    assert ratings["A"].rating == pytest.approx(190.85, abs=0.1)


def test_ladder_with_perfect_player_bounds_only_that_player():
    results = {
        ("A", "B"): (100, 0, 0),
        ("A", "C"): (100, 0, 0),
        ("B", "C"): (60, 10, 30),
    }
    ratings = {r.name: r for r in fit_ladder(results, "B")}
    # A swept the field: it is a bound, with no interval and no infinity...
    assert ratings["A"].bound == ">"
    assert ratings["A"].low is None and ratings["A"].high is None
    assert ratings["A"].format().startswith(">")
    for r in ratings.values():
        assert math.isfinite(r.rating)
        json.dumps(r.to_dict(), allow_nan=False)
    # ...but everybody else is still measured properly, the anchor included.
    assert ratings["B"].bound is None and ratings["B"].rating == 0.0
    assert ratings["B"].format_interval() == "anchor"
    only_bc = {r.name: r for r in fit_ladder({("B", "C"): (60, 10, 30)}, "B")}
    assert ratings["C"].bound is None
    assert ratings["C"].rating == pytest.approx(only_bc["C"].rating, abs=1e-6)
    assert ratings["C"].low == pytest.approx(only_bc["C"].low, abs=1e-6)
    assert ratings["C"].low < ratings["C"].rating < ratings["C"].high < 0


def test_ladder_all_zero_player_is_a_lower_bound_of_strength():
    results = {("A", "B"): (0, 0, 50), ("A", "C"): (0, 0, 50), ("B", "C"): (30, 0, 20)}
    ratings = {r.name: r for r in fit_ladder(results, "B")}
    assert ratings["A"].bound == "<"
    assert math.isfinite(ratings["A"].rating)
    assert ratings["C"].bound is None and ratings["C"].low is not None


def test_ladder_flags_are_relative_to_the_anchor():
    results = {("A", "B"): (100, 0, 0), ("A", "C"): (100, 0, 0), ("B", "C"): (60, 10, 30)}
    from_a = {r.name: r for r in fit_ladder(results, "A")}
    assert from_a["A"].bound is None  # the anchor itself is never "bounded"
    assert from_a["B"].bound == "<" and from_a["C"].bound == "<"
    assert from_a["B"].low is None


def test_ladder_does_not_clamp_large_but_finite_ratings():
    # A chain of ~97.5% results closed by one game each way: the fit exists, so
    # ratings far beyond +-800 must be reported with intervals, not collapsed to a cap.
    results = {("A", "B"): (95, 5, 0), ("B", "C"): (95, 5, 0), ("C", "D"): (95, 5, 0), ("D", "A"): (0, 1, 1)}
    ratings = {r.name: r for r in fit_ladder(results, "D")}
    assert all(r.bound is None and r.low is not None for r in ratings.values())
    assert ratings["A"].rating > ratings["B"].rating > ELO_CAP > ratings["C"].rating > 0
    assert ratings["A"].rating > 1.5 * ELO_CAP  # distinguishable: not clamped to 800


def test_ladder_rejects_unknown_anchor_and_self_play():
    with pytest.raises(ValueError):
        fit_ladder({("A", "B"): (1, 0, 1)}, "Z")
    with pytest.raises(ValueError):
        fit_ladder({("A", "A"): (1, 0, 1)}, "A")


def test_ladder_interval_coverage_is_at_least_nominal():
    """Simulated round robins: the fitted interval should cover the truth about
    95% of the time."""
    rng = random.Random(7)
    truth = {"A": 0.0, "B": 80.0, "C": 200.0}
    hits = total = 0
    for _ in range(150):
        results = {}
        for a, b in (("A", "B"), ("A", "C"), ("B", "C")):
            p = elo_to_score(truth[a] - truth[b])
            w = sum(rng.random() < p for _ in range(80))  # draw-free, so the true Elo is exact
            results[(a, b)] = (w, 0, 80 - w)
        for r in fit_ladder(results, "A"):
            if r.name == "A":
                continue
            total += 1
            hits += r.low <= truth[r.name] <= r.high
    assert hits / total >= 0.92


# --------------------------------------------------------------------------
# Openings
# --------------------------------------------------------------------------


def test_openings_are_enough_legal_short_and_distinct():
    openings = get_openings()
    assert len(openings) >= 50
    final_positions = set()
    for line in openings:
        assert 4 <= len(line) <= 12
        board = chess.Board()
        for uci in line:
            move = chess.Move.from_uci(uci)
            assert move in board.legal_moves
            board.push(move)
        assert not board.is_game_over()
        final_positions.add(board._transposition_key())
    assert len(final_positions) == len(openings)  # no duplicated starting positions


def test_select_openings_is_reproducible_distinct_and_bounded():
    a = select_openings(50, seed=3)
    assert a == select_openings(50, seed=3)
    assert len(set(a)) == 50
    assert a != select_openings(50, seed=4)
    with pytest.raises(ValueError):
        select_openings(len(get_openings()) + 1)
    with pytest.raises(ValueError):
        select_openings(0)


# --------------------------------------------------------------------------
# Reference players
# --------------------------------------------------------------------------


def test_random_player_is_legal_reproducible_and_reseeded_per_game():
    board = chess.Board()
    a, b = RandomPlayer(seed=5), RandomPlayer(seed=5)
    a.new_game(), b.new_game()
    picks_a = [a.choose_move(board) for _ in range(20)]
    picks_b = [b.choose_move(board) for _ in range(20)]
    assert picks_a == picks_b
    assert all(m in board.legal_moves for m in picks_a)
    assert len(set(picks_a)) > 1
    # The second game is reseeded: same seed, same sequence as game 2 of a twin...
    a.new_game(), b.new_game()
    assert [a.choose_move(board) for _ in range(20)] == [b.choose_move(board) for _ in range(20)]
    # ...but game 2 is not a replay of game 1 (different key).
    third = RandomPlayer(seed=5)
    third.new_game()
    first_game = [third.choose_move(board) for _ in range(20)]
    third.new_game()
    assert [third.choose_move(board) for _ in range(20)] != first_game
    assert RandomPlayer(seed=6).name == "random"


def test_random_player_for_game_key_makes_games_independent_of_history():
    board = chess.Board()
    fresh = RandomPlayer(seed=1)
    veteran = RandomPlayer(seed=1)
    for _ in range(5):
        veteran.new_game()
    fresh.for_game("k"), veteran.for_game("k")
    fresh.new_game(), veteran.new_game()
    assert [fresh.choose_move(board) for _ in range(10)] == [veteran.choose_move(board) for _ in range(10)]
    other = RandomPlayer(seed=1)
    other.for_game("different")
    other.new_game()
    assert [other.choose_move(board) for _ in range(10)] != [fresh.choose_move(board) for _ in range(10)]


def test_greedy_takes_mate_then_best_capture_and_is_deterministic():
    mate_in_one = chess.Board("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1")
    assert GreedyPlayer().choose_move(mate_in_one) == chess.Move.from_uci("a1a8")
    # Free queen on d5 (pawn takes) vs other moves.
    capture = chess.Board("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1")
    assert GreedyPlayer().choose_move(capture) == chess.Move.from_uci("e4d5")
    board = chess.Board()
    before = board.fen()
    first = GreedyPlayer().choose_move(board)
    assert board.fen() == before and board.move_stack == []
    assert GreedyPlayer().choose_move(board) == first
    assert first in board.legal_moves


def test_greedy_prefers_mate_over_a_bigger_capture():
    # Black queen on d1 can be captured by the rook (a big gain), but Ra8 is mate.
    board = chess.Board("6k1/5ppp/8/8/8/8/5PPP/R2q2K1 w - - 0 1")
    assert GreedyPlayer().choose_move(board) == chess.Move.from_uci("a1d1")  # sanity: no mate here
    board = chess.Board("6k1/5ppp/8/8/8/3q4/5PPP/R5K1 w - - 0 1")
    for move in board.legal_moves:
        board.push(move)
        is_mate = board.is_checkmate()
        board.pop()
        if is_mate:
            assert move == GreedyPlayer().choose_move(board)


# --------------------------------------------------------------------------
# Fair games
# --------------------------------------------------------------------------


def test_players_satisfy_the_contract():
    for player in (RandomPlayer(), GreedyPlayer(), Scripted("s")):
        assert isinstance(player, Player)


def test_new_game_is_called_on_both_players_before_play():
    white, black = Scripted("w", FOOLS_MATE_WHITE), Scripted("b", FOOLS_MATE_BLACK)
    play_game(white, black)
    assert white.new_game_calls == 1 and black.new_game_calls == 1


def test_checkmate_is_recorded():
    result = play_game(Scripted("w", FOOLS_MATE_WHITE), Scripted("b", FOOLS_MATE_BLACK))
    assert (result.result, result.termination, result.offender) == ("0-1", "checkmate", None)
    assert result.moves == ("f2f3", "e7e5", "g2g4", "d8h4")
    assert result.score_for("b") == 1.0 and result.score_for("w") == 0.0


def test_illegal_move_is_a_loss_with_its_own_reason():
    result = play_game(IllegalMover("cheat"), Scripted("honest"))
    assert result.termination == "illegal_move"
    assert result.result == "0-1" and result.offender == "cheat"
    # ...also when the cheater plays Black
    result = play_game(Scripted("honest"), IllegalMover("cheat"))
    assert result.termination == "illegal_move" and result.result == "1-0"


@pytest.mark.parametrize("value", [None, "e2e4", chess.Move.null(), 42])
def test_non_move_return_values_are_illegal_moves(value):
    result = play_game(NotAMove("odd", value), Scripted("honest"))
    assert result.termination == "illegal_move" and result.result == "0-1"


@pytest.mark.parametrize(
    "move, detail",
    [
        (chess.Move(64, 65), "invalid square"),
        (chess.Move(chess.E2, 64), "invalid square"),
        (chess.Move(chess.E2, 28.0), "invalid square"),
        (chess.Move(chess.E2, chess.E4, drop=-7), "drop move"),
        (chess.Move(chess.E2 - 64, chess.E4), "invalid square"),
        (chess.Move(chess.E2, chess.E4 - 64), "invalid square"),
        (chess.Move(chess.E2, chess.E4, promotion=99), "invalid promotion"),
        (chess.Move(chess.E2, chess.E4, promotion=chess.KING), "invalid promotion"),
    ],
)
def test_malformed_moves_are_illegal_moves_with_safe_details(move, detail):
    result = play_game(NotAMove("broken", move), Scripted("honest"))
    assert (result.result, result.termination, result.offender) == ("0-1", "illegal_move", "broken")
    assert detail in result.detail
    assert result.moves == ()


def test_non_move_diagnostic_does_not_format_the_response():
    class BrokenRepr:
        def __repr__(self):
            raise RuntimeError("cannot format response")

    result = play_game(NotAMove("broken", BrokenRepr()), Scripted("honest"))
    assert result.termination == "illegal_move"
    assert "BrokenRepr" in result.detail


def test_exception_is_a_loss_with_its_own_reason():
    result = play_game(Scripted("honest"), Crasher("crash"))
    assert result.termination == "exception"
    assert result.result == "1-0" and result.offender == "crash"
    assert "RuntimeError" in result.detail


def test_new_game_exception_is_a_loss_too():
    class BadReset(Scripted):
        def new_game(self):
            raise ValueError("no reset")

    result = play_game(Scripted("honest"), BadReset("bad"))
    assert result.termination == "exception" and result.offender == "bad" and result.result == "1-0"


def test_board_mutation_cannot_affect_the_game():
    clean = play_game(Scripted("w"), Scripted("b"), max_plies=30)
    vandal = BoardMutator("w")
    result = play_game(vandal, Scripted("b"), max_plies=30)
    assert result.moves == clean.moves and result.termination == clean.termination
    assert vandal.saw_boards  # it really did get (and trash) boards


def test_ply_cap_and_repetition_are_draws_with_reasons():
    shuffle_w = ["g1f3", "f3g1"] * 20
    shuffle_b = ["g8f6", "f6g8"] * 20
    capped = play_game(Scripted("w", shuffle_w), Scripted("b", shuffle_b), max_plies=3)
    assert (capped.result, capped.termination) == ("1/2-1/2", "ply_cap")
    assert len(capped.moves) == 3
    repeated = play_game(Scripted("w", shuffle_w), Scripted("b", shuffle_b), max_plies=300)
    assert (repeated.result, repeated.termination) == ("1/2-1/2", "threefold_repetition")


def test_natural_endings_are_classified():
    end = match_module._natural_end
    assert end(chess.Board("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), 300) == ("1/2-1/2", "stalemate")
    assert end(chess.Board("8/8/8/4k3/8/8/8/4K3 w - - 0 1"), 300) == ("1/2-1/2", "insufficient_material")
    assert end(chess.Board("4k3/8/8/8/8/8/4R3/4K3 w - - 100 80"), 300) == ("1/2-1/2", "fifty_moves")
    assert end(chess.Board("4k3/8/8/8/8/8/4R3/4K3 w - - 10 40"), 300) is None


def test_opening_is_played_before_the_players_take_over():
    opening = get_openings()[0]
    result = play_game(Scripted("w"), Scripted("b"), opening, max_plies=len(opening) + 2)
    assert result.moves[: len(opening)] == opening
    assert result.opening == opening


def test_null_uci_opening_move_is_rejected_before_player_reset():
    white, black = Scripted("white"), Scripted("black")
    with pytest.raises(ValueError, match="null move"):
        play_game(white, black, opening=("e2e4", "0000"))
    assert white.new_game_calls == black.new_game_calls == 0


def test_null_san_opening_move_is_rejected(monkeypatch):
    from chessbot.arena import openings

    monkeypatch.setattr(openings, "_LINES", "e4 --")
    # Exercise the parser regardless of whether earlier tests cached the book.
    with pytest.raises(ValueError, match=r"bad opening line .*null move"):
        get_openings.__wrapped__()


# --------------------------------------------------------------------------
# Matches
# --------------------------------------------------------------------------


def test_match_plays_every_opening_with_both_colours():
    match = play_match("greedy", "random", games=20, seed=2)
    assert len(match.games) == 20
    by_opening: dict[int, set[tuple[str, str]]] = {}
    for g in match.games:
        by_opening.setdefault(g.opening_index, set()).add((g.white, g.black))
    assert len(by_opening) == 10
    for colourings in by_opening.values():
        assert colourings == {("greedy", "random"), ("random", "greedy")}
    openings = [g.opening for g in match.games]
    assert len(set(openings)) == 10
    assert all(g.moves[: len(g.opening)] == g.opening for g in match.games)


def test_match_is_reproducible_across_runs():
    a = play_match("greedy", "random", games=16)
    b = play_match("greedy", "random", games=16)
    assert a.games == b.games


def test_match_result_is_identical_for_any_worker_count():
    one = play_match("greedy", "random:seed=3", games=24, workers=1)
    two = play_match("greedy", "random:seed=3", games=24, workers=2)
    three = play_match("greedy", "random:seed=3", games=24, workers=3)
    assert one.games == two.games == three.games


def test_greedy_clearly_beats_random():
    match = play_match("greedy", "random", games=40)
    est = match.elo()
    assert est.low > 0


def test_match_rejects_bad_game_counts_and_duplicate_names():
    for bad in (0, 1, 7, -2):
        with pytest.raises(ValueError):
            play_match("greedy", "random", games=bad)
    with pytest.raises(ValueError):
        play_match("greedy", "greedy", games=4)


def test_cheating_players_are_counted_in_a_match():
    match = play_match(lambda: IllegalMover("cheat"), "greedy", games=10)
    assert all(g.termination == "illegal_move" and g.offender == "cheat" for g in match.games)
    from chessbot.arena.match import count_forfeits, match_summary

    assert count_forfeits(match.games, "cheat")["illegal_moves"] == 10
    summary = match_summary(match)
    assert summary["forfeits"]["cheat"]["illegal_moves"] == 10
    assert summary["a_wins"] == 0 and summary["a_losses"] == 10
    assert summary["elo_a_minus_b"]["bound"] == "<"
    json.dumps(summary, allow_nan=False)


def test_match_counts_malformed_move_forfeits_and_writes_legal_pgn(tmp_path):
    match = play_match(lambda: NotAMove("broken", chess.Move(64, 65)), "greedy", games=4)
    assert match.record() == (0, 0, 4)
    assert match_module.count_forfeits(match.games, "broken") == {"illegal_moves": 4, "exceptions": 0}
    assert {g.result for g in match.games if g.white == "broken"} == {"0-1"}
    assert {g.result for g in match.games if g.black == "broken"} == {"1-0"}

    path = tmp_path / "games.pgn"
    match_module.write_pgn(match.games, path)
    with path.open() as handle:
        games = list(iter(lambda: chess.pgn.read_game(handle), None))
    assert len(games) == len(match.games)
    for pgn, result in zip(games, match.games):
        assert not pgn.errors
        assert pgn.headers["Termination"] == "illegal_move"
        assert pgn.headers["Offender"] == "broken"
        assert pgn.headers["Result"] == result.result
        board = pgn.board()
        moves = tuple(pgn.mainline_moves())
        assert tuple(move.uci() for move in moves) == result.moves
        for move in moves:
            assert move in board.legal_moves
            board.push(move)


def test_round_robin_and_ladder_summary(tmp_path):
    ladder = play_round_robin(["random", "greedy", "random:seed=9"], games_per_pair=12, workers=2)
    assert len(ladder.pairs) == 3 and len(ladder.all_games()) == 36
    again = play_round_robin(["random", "greedy", "random:seed=9"], games_per_pair=12, workers=1)
    assert ladder.all_games() == again.all_games()
    ratings = {r.name: r for r in ladder.ratings()}
    assert ratings["random"].rating == 0.0
    assert ratings["greedy"].rating > 0 or ratings["greedy"].bound == ">"
    from chessbot.arena.match import ladder_markdown, ladder_summary, write_pgn

    summary = ladder_summary(ladder)
    json.dumps(summary, allow_nan=False)
    text = ladder_markdown(summary)
    assert "relative to this ladder" in text and "Illegal moves" in text
    path = tmp_path / "games.pgn"
    write_pgn(ladder.all_games(), path)
    with open(path) as handle:
        games = list(iter(lambda: chess.pgn.read_game(handle), None))
    assert len(games) == 36
    assert games[0].headers["Termination"] == ladder.all_games()[0].termination
    assert len(list(games[0].mainline_moves())) == len(ladder.all_games()[0].moves)


def test_round_robin_validation():
    with pytest.raises(ValueError):
        play_round_robin(["random"], 4)
    with pytest.raises(ValueError):
        play_round_robin(["random", "random"], 4)
    with pytest.raises(ValueError):
        play_round_robin(["random", "greedy"], 4, anchor="nobody")


def test_no_wall_clock_anywhere_in_the_arena():
    import re

    for path in (ROOT / "chessbot" / "arena").glob("*.py"):
        text = path.read_text()
        assert not re.search(r"\b(time\.time|perf_counter|monotonic|time\.sleep|movetime|import time)\b", text), path


# --------------------------------------------------------------------------
# Specs
# --------------------------------------------------------------------------


def test_specs_build_players():
    assert build_player("random").name == "random"
    assert build_player("random:seed=4").seed == 4
    assert build_player("greedy").name == "greedy"
    assert isinstance(build_player("greedy"), Player)


@pytest.mark.parametrize(
    "spec",
    ["", "chess", "greedy:x=1", "random:seed=x", "random:depth=3", "engine:", "engine:depth=0", "engine:depth=x",
     "engine:time=5", "uci:", "uci:foo", "uci:foo@depth=0", "uci:foo@depth=x", "uci:foo@bar"],
)
def test_bad_specs_raise_spec_error(spec):
    with pytest.raises(SpecError):
        build_player(spec)


def test_engine_spec_imports_lazily_and_reports_a_missing_engine(monkeypatch):
    assert "chessbot.arena.spec" in sys.modules
    monkeypatch.setitem(sys.modules, "chessbot.engine", None)  # makes the import fail
    with pytest.raises(SpecError, match="EnginePlayer is not available"):
        build_player("engine:depth=3")
    # Everything else still works while the engine is unavailable.
    assert build_player("greedy").name == "greedy"


def test_engine_spec_passes_limits_through(monkeypatch):
    import types

    seen = {}

    class Fake:
        def __init__(self, depth=None, nodes=None, name=None, evaluate=None):
            seen.update(depth=depth, nodes=nodes, name=name)
            self.name = name

    module = types.ModuleType("chessbot.engine")
    module.EnginePlayer = Fake
    monkeypatch.setitem(sys.modules, "chessbot.engine", module)
    build_player("engine:depth=3")
    assert seen == {"depth": 3, "nodes": None, "name": "engine:depth=3"}
    build_player("engine:nodes=20000")
    assert seen == {"depth": None, "nodes": 20000, "name": "engine:nodes=20000"}


# --------------------------------------------------------------------------
# UciPlayer, against a tiny UCI engine written for this test
# --------------------------------------------------------------------------

FAKE_ENGINE = textwrap.dedent(
    """
    import sys
    import chess

    log = sys.argv[1]
    board = chess.Board()
    def note(text):
        with open(log, "a") as f:
            f.write(text + "\\n")
    for line in sys.stdin:
        parts = line.split()
        if not parts:
            continue
        cmd = parts[0]
        if cmd == "uci":
            print("id name fake", flush=True)
            print("option name Threads type spin default 1 min 1 max 8", flush=True)
            print("uciok", flush=True)
        elif cmd == "isready":
            print("readyok", flush=True)
        elif cmd == "setoption":
            note(line.strip())
        elif cmd == "ucinewgame":
            note("newgame")
        elif cmd == "position":
            if parts[1] == "startpos":
                board = chess.Board()
                rest = parts[2:]
            else:
                board = chess.Board(" ".join(parts[2:8]))
                rest = parts[8:]
            if rest and rest[0] == "moves":
                for m in rest[1:]:
                    board.push_uci(m)
        elif cmd == "go":
            note(line.strip())
            move = sorted(board.legal_moves, key=lambda m: m.uci())[0]
            print("bestmove " + move.uci(), flush=True)
        elif cmd == "quit":
            break
    """
)


@pytest.fixture
def fake_engine(tmp_path):
    script = tmp_path / "fake_uci.py"
    script.write_text(FAKE_ENGINE)
    log = tmp_path / "log.txt"
    command = shlex.join([sys.executable, str(script), str(log)])
    return command, log


def test_uci_player_plays_legal_games_with_depth_limit_and_options(fake_engine):
    command, log = fake_engine
    player = UciPlayer(command, {"Threads": 2}, chess.engine.Limit(depth=4), name="fake")
    try:
        result = play_game(player, GreedyPlayer(), get_openings()[0], max_plies=24)
        assert result.termination not in ("illegal_move", "exception")
        again = play_game(GreedyPlayer(), player, get_openings()[1], max_plies=24)
        assert again.termination not in ("illegal_move", "exception")
    finally:
        player.close()
    text = log.read_text()
    assert "Threads value 2" in text
    assert text.count("newgame") >= 2  # ucinewgame before each game
    assert "go depth 4" in text
    assert "movetime" not in text and "wtime" not in text  # no clock sent


def test_uci_spec_builds_a_uci_player_without_starting_it(fake_engine):
    command, _ = fake_engine
    player = build_player(f"uci:{command}@nodes=500@Threads=1")
    assert isinstance(player, UciPlayer)
    assert player.limit.nodes == 500 and player.limit.depth is None
    assert player.options == {"Threads": "1"}
    assert player._engine is None  # lazily started


def test_uci_player_rejects_clock_limits_and_missing_limits():
    with pytest.raises(ValueError):
        UciPlayer("engine", limit=chess.engine.Limit(time=1.0, depth=3))
    with pytest.raises(ValueError):
        UciPlayer("engine", limit=chess.engine.Limit())
    with pytest.raises(ValueError):
        UciPlayer("engine")


def test_uci_player_crash_counts_as_a_loss_not_a_hang(tmp_path):
    script = tmp_path / "dies.py"
    script.write_text("import sys\nfor line in sys.stdin:\n    if line.startswith('uci'):\n        print('uciok', flush=True)\n    if line.startswith('isready'):\n        print('readyok', flush=True)\n    if line.startswith('go'):\n        sys.exit(1)\n")
    player = UciPlayer(shlex.join([sys.executable, str(script)]), limit=chess.engine.Limit(depth=1))
    result = play_game(player, GreedyPlayer(), max_plies=10)
    assert result.termination == "exception" and result.offender == player.name


# --------------------------------------------------------------------------
# Scripts
# --------------------------------------------------------------------------


def _run_script(*args):
    return subprocess.run(
        [sys.executable, *map(str, args)], cwd=ROOT, capture_output=True, text=True, timeout=120
    )


def test_run_ladder_script_writes_the_three_files(tmp_path):
    out = tmp_path / "ladder"
    proc = _run_script(
        "scripts/run_ladder.py", "--players", "random", "greedy", "--games-per-pair", "8",
        "--workers", "2", "--out", out,
    )
    assert proc.returncode == 0, proc.stderr
    assert (out / "games.pgn").stat().st_size > 0
    summary = json.loads((out / "summary.json").read_text())
    assert [p["name"] for p in summary["players"]] == ["random", "greedy"]
    assert "Illegal moves" in (out / "summary.md").read_text()
    # Reproducible byte for byte on a re-run with a different worker count.
    out2 = tmp_path / "ladder2"
    assert _run_script(
        "scripts/run_ladder.py", "--players", "random", "greedy", "--games-per-pair", "8",
        "--workers", "1", "--out", out2,
    ).returncode == 0
    for name in ("games.pgn", "summary.json", "summary.md"):
        assert (out / name).read_bytes() == (out2 / name).read_bytes()


def test_run_match_script_and_bad_spec(tmp_path):
    proc = _run_script("scripts/run_match.py", "--a", "greedy", "--b", "random", "--games", "6")
    assert proc.returncode == 0, proc.stderr
    assert "95% interval" in proc.stdout
    bad = _run_script("scripts/run_match.py", "--a", "nonsense", "--b", "random", "--games", "6")
    assert bad.returncode != 0 and "unknown player spec" in bad.stderr


def test_play_script_lets_a_human_resign():
    proc = subprocess.run(
        [sys.executable, "scripts/play.py", "--opponent", "random"],
        cwd=ROOT, input="e4\nresign\n", capture_output=True, text=True, timeout=60,
    )
    assert proc.returncode == 0, proc.stderr
    assert "You resigned." in proc.stdout

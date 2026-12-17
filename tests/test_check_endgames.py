"""Tests for scripts/check_endgames.py: the real lesson file passes, and every rule catches a bad position."""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path

import chess
import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("check_endgames", ROOT / "scripts" / "check_endgames.py")
ce = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ce)

DATA = json.loads((ROOT / "site" / "data" / "endgames" / "lessons.json").read_text(encoding="utf-8"))


def pos(fen: str, goal: str, moves: int = 10, **extra) -> dict:
    return {"id": "t", "title": "t", "fen": fen, "goal": goal, "moves": moves, "hint": "h", **extra}


def problems(fen: str, goal: str, moves: int = 10, exact: bool = False) -> list[str]:
    return ce.check_position(pos(fen, goal, moves), exact=exact)


def test_the_shipped_lessons_pass_every_check_including_the_exact_king_and_pawn_result():
    assert ce.check_all(DATA, exact=True) == []


def test_main_reports_ok_and_returns_zero(capsys):
    assert ce.main(["--no-exact"]) == 0
    assert "ok: 5 stages" in capsys.readouterr().out


def test_every_position_has_the_player_to_move_and_all_goals_are_used():
    goals = set()
    for stage in DATA["stages"]:
        for lesson in stage["lessons"]:
            for p in lesson["positions"]:
                board = chess.Board(p["fen"])
                assert board.is_valid() and not board.is_game_over()
                goals.add(p["goal"])
    assert goals == {"mate", "promote", "draw"}


def test_a_legal_position_with_a_sensible_goal_has_no_problems():
    assert problems("8/8/8/3k4/8/8/2Q5/4K3 w - - 0 1", "mate") == []
    assert problems("8/8/5k2/8/P7/8/8/6K1 w - - 0 1", "promote", 8) == []
    assert problems("4k3/8/r7/3KP3/8/8/8/6R1 b - - 0 1", "draw", 20) == []


@pytest.mark.parametrize(
    "fen, text",
    [
        ("8/8/8/3k4/3K4/8/8/8 w - - 0 1", "not a legal position"),  # kings touch
        ("8/8/8/8/8/8/8/8 w - - 0 1", "not a legal position"),  # no kings
        ("4k3/8/8/8/8/8/4R3/4K3 w - - 0 1", "not a legal position"),  # Black is in check and White is to move
        ("not a fen", "not a FEN"),
        ("8/8/8/3k4/8/8/2Q5/4K3 w - -", "all six fields"),
    ],
)
def test_illegal_positions_are_caught(fen, text):
    assert any(text in p for p in problems(fen, "mate")), problems(fen, "mate")


def test_castling_and_en_passant_rights_are_not_allowed():
    out = problems("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "mate")
    assert any("castling" in p for p in out)


def test_a_finished_game_or_a_stuck_side_is_caught():
    mated = problems("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "mate")
    assert any("already over" in p for p in mated)
    stalemate = problems("7k/5Q2/8/6K1/8/8/8/8 b - - 0 1", "mate")
    assert any("already over" in p for p in stalemate)


def test_the_goal_must_make_sense_on_the_board():
    # A lone knight cannot mate: the position is a dead draw before anyone moves.
    assert any("already over" in p for p in problems("8/8/8/3k4/8/8/2N5/4K3 w - - 0 1", "mate"))
    # Promote with no pawn.
    assert any("no pawn" in p for p in problems("8/8/8/3k4/8/8/2Q5/4K3 w - - 0 1", "promote"))
    # A pawn too far from the last rank for the move limit.
    assert any("no pawn" in p for p in problems("8/8/5k2/8/8/8/P7/6K1 w - - 0 1", "promote", 3))
    # Draw with nothing to hold: the other side is a bare king.
    assert any("nothing to hold" in p for p in problems("8/8/8/3k4/8/8/8/Q3K3 w - - 0 1", "draw"))


def test_fields_and_limits_are_checked():
    base = pos("8/8/8/3k4/8/8/2Q5/4K3 w - - 0 1", "mate")
    for field in ("id", "title", "fen", "goal", "moves", "hint"):
        broken = {k: v for k, v in base.items() if k != field}
        assert ce.check_position(broken, exact=False), field
    assert any("unknown goal" in p for p in problems(base["fen"], "win"))
    assert any("moves must be" in p for p in problems(base["fen"], "mate", 0))
    assert any("moves must be" in p for p in problems(base["fen"], "mate", 61))
    assert any("hint is empty" in p for p in ce.check_position({**base, "hint": " "}, exact=False))


def test_king_and_pawn_results_are_exact():
    board = chess.Board
    # Known results: the opposition and the rule of the square.
    assert ce.kpk_result(board("4k3/8/3K4/3P4/8/8/8/8 w - - 0 1")) is True  # Ke6 wins
    assert ce.kpk_result(board("8/3k4/8/3K4/3P4/8/8/8 w - - 0 1")) is False  # White to move: a draw
    assert ce.kpk_result(board("8/3k4/8/3K4/3P4/8/8/8 b - - 0 1")) is True  # Black to move: White wins
    assert ce.kpk_result(board("8/8/5k2/8/P7/8/8/6K1 w - - 0 1")) is True  # outside the square
    assert ce.kpk_result(board("8/8/3k4/8/P7/8/8/6K1 b - - 0 1")) is False  # inside the square
    # The pawn belongs to Black: the same table, flipped.
    assert ce.kpk_result(board("6k1/8/8/p7/8/5K2/8/8 b - - 0 1")) is True
    # Not king and pawn against king.
    assert ce.kpk_result(board("8/8/8/3k4/8/8/2Q5/4K3 w - - 0 1")) is None
    assert ce.kpk_result(board("8/5pp1/6k1/8/P7/5K2/5PP1/8 w - - 0 1")) is None


def test_a_wrong_king_and_pawn_claim_is_caught_when_exact_checking_is_on():
    drawn = "8/3k4/8/3K4/3P4/8/8/8 w - - 0 1"  # a draw: a claim to promote is wrong
    assert any("exact result" in p for p in problems(drawn, "promote", 30, exact=True))
    assert problems(drawn, "promote", 30, exact=False) == []
    won = "3k4/8/3K4/3P4/8/8/8/8 b - - 0 1"  # Black to move and loses: a claim to draw is wrong
    assert any("exact result" in p for p in problems(won, "draw", 30, exact=True))


def test_the_whole_file_rules():
    def check(mutate):
        data = copy.deepcopy(DATA)
        mutate(data)
        return ce.check_all(data, exact=False)

    assert check(lambda d: None) == []
    assert any("version" in p for p in check(lambda d: d.update(version=2)))
    assert any("five stages" in p for p in check(lambda d: d["stages"].pop()))
    assert any("duplicate id" in p for p in check(lambda d: d["stages"][0]["lessons"][1].update(id=d["stages"][0]["lessons"][0]["id"])))
    assert any("needs 2 to 4" in p for p in check(lambda d: d["stages"][0]["lessons"][0].update(positions=d["stages"][0]["lessons"][0]["positions"][:1])))
    assert any("text must be" in p for p in check(lambda d: d["stages"][0]["lessons"][0].update(text=[])))
    assert any("idea is empty" in p for p in check(lambda d: d["stages"][0]["lessons"][0].update(idea="")))
    assert any("minutes" in p for p in check(lambda d: d["stages"][0]["lessons"][0].update(minutes=0)))
    assert any("no stages" in p for p in ce.check_all({"version": 1}, exact=False))


def test_main_fails_on_a_bad_file(tmp_path, capsys):
    data = copy.deepcopy(DATA)
    data["stages"][0]["lessons"][0]["positions"][0]["fen"] = "8/8/8/3k4/3K4/8/8/8 w - - 0 1"
    path = tmp_path / "lessons.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    assert ce.main(["--no-exact", str(path)]) == 1
    assert "not a legal position" in capsys.readouterr().out

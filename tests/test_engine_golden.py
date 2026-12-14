"""Golden records for the default full-width search (issue #54).

Regenerate the fixture explicitly with ``python scripts/record_engine_golden.py``.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

import chess
import pytest

from chessbot.engine.search import MATE_BOUND, Searcher


DATA = json.loads((Path(__file__).parent / "data/engine_golden.json").read_text())
POSITIONS = DATA["positions"]


def _board(row: dict) -> chess.Board:
    board = chess.Board(row["start_fen"])
    for move in row["moves"]:
        board.push_uci(move)
    return board


def test_golden_coverage() -> None:
    assert DATA["seed"] == 54
    assert DATA["node_budget"] == 500
    assert Counter(row["category"] for row in POSITIONS) == {
        "opening": 17, "playout": 16, "sparse": 86,
        "check": 12, "mate": 6, "repetition": 12, "qcheck": 4,
    }
    assert len({(row["start_fen"], tuple(row["moves"])) for row in POSITIONS}) == len(POSITIONS)
    depth_five = [row for row in POSITIONS if "depth_5" in row["results"]]
    assert len(depth_five) == 1
    assert depth_five[0]["category"] == "opening"
    assert depth_five[0]["start_fen"] == chess.STARTING_FEN
    assert depth_five[0]["moves"] == []
    for row in POSITIONS:
        board = _board(row)
        assert board.is_valid() and not board.is_game_over()
        if row["category"] == "check":
            assert board.is_check()
        if row["category"] == "repetition":
            assert board.is_repetition(2)
        if row["category"] == "mate":
            assert abs(row["results"]["depth_4"]["score"]) > MATE_BOUND
        expected_limits = {"depth_1", "depth_2", "depth_3", "depth_4", "nodes_500"}
        if row is depth_five[0]:
            expected_limits.add("depth_5")
        assert set(row["results"]) == expected_limits


@pytest.mark.parametrize(
    "row", POSITIONS,
    ids=[f"{i:03d}-{row['category']}" for i, row in enumerate(POSITIONS)],
)
def test_default_search_matches_record(row: dict) -> None:
    board = _board(row)
    for limit, expected in row["results"].items():
        kind, amount = limit.split("_")
        result = Searcher().search(board, **{kind: int(amount)})
        actual = {
            "move": result.move.uci(), "score": result.score,
            "depth": result.depth, "nodes": result.nodes,
        }
        assert actual == expected, f"{row['category']} {limit}: {row['start_fen']} {row['moves']}"


def test_recorder_invalid_line_reports_start_fen_and_moves() -> None:
    import importlib.util
    import random

    path = Path(__file__).parents[1] / "scripts/record_engine_golden.py"
    spec = importlib.util.spec_from_file_location("record_engine_golden", path)
    recorder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(recorder)
    invalid = "8/8/8/8/8/8/8/8 w - - 0 1"  # no kings
    with pytest.raises(AssertionError) as info:
        recorder._random_line(random.Random(0), invalid, 3)
    assert info.value.args[0] == (invalid, [])

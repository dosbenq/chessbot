from collections import Counter

import chess
import pytest

from chessbot.arena.openings import get_openings as get_original_openings
from chessbot.arena.openings_large import get_openings, select_openings
from scripts.build_openings import balanced


def replay(line: tuple[str, ...]) -> chess.Board:
    board = chess.Board()
    for uci in line:
        move = chess.Move.from_uci(uci)
        assert move in board.legal_moves, (line, uci)
        board.push(move)
    return board


def test_large_openings_are_legal_unique_balanced_and_independent():
    pool = get_openings()
    assert len(pool) >= 5_000
    # Clock differences and irrelevant en passant targets do not distinguish starts.
    seen = {
        replay(line).fen(en_passant="legal").rsplit(" ", 2)[0]
        for line in get_original_openings()
    }
    for line in pool:
        assert 6 <= len(line) <= 12
        board = replay(line)
        position = board.fen(en_passant="legal").rsplit(" ", 2)[0]
        assert position not in seen, line
        assert balanced(board), line
        seen.add(position)


def test_large_openings_cover_varied_early_positions():
    pool = get_openings()
    families = Counter(line[:2] for line in pool)
    assert len(families) >= 25
    assert len({line[:4] for line in pool}) >= 60
    assert max(families.values()) < len(pool) // 4
    assert {len(line) for line in pool} == set(range(6, 13))


def test_selection_is_seeded_and_without_replacement():
    selection = select_openings(200, seed=19)
    full_selection = select_openings(len(get_openings()), seed=19)
    assert selection == select_openings(200, seed=19)
    assert selection == select_openings(300, seed=19)[:200]
    assert selection == full_selection[:200]
    assert selection != select_openings(200, seed=20)
    assert len(set(selection)) == 200
    assert set(full_selection) == set(get_openings())


@pytest.mark.parametrize("count", [0, -1, 10_000])
def test_selection_rejects_out_of_range_counts(count):
    with pytest.raises(ValueError):
        select_openings(count)

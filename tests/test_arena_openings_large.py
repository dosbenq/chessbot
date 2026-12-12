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


def test_original_128_openings_are_unchanged():
    # Every published result used these lines in this order. A change here would
    # make those results irreproducible, so pin the exact content.
    import hashlib
    import json

    original = get_original_openings()
    assert len(original) == 128
    digest = hashlib.sha256(
        json.dumps([list(line) for line in original], separators=(",", ":")).encode()
    ).hexdigest()
    assert digest == "5b9c0090dbb5d7ced1fe5f922b6dccc1cce591572e468e74fc56b497df81059e"


def test_large_set_has_no_duplicate_lines_or_overlap_with_the_original():
    pool = get_openings()
    assert len(set(pool)) == len(pool)
    assert not set(pool) & set(get_original_openings())
    # The same position reached by two different move orders is also a duplicate.
    keys = {tuple(replay(line).fen(en_passant="legal").split()[:4]) for line in pool}
    assert len(keys) == len(pool)


def test_nothing_that_chooses_a_move_reads_the_test_openings():
    # Fair play: opening sets exist only to test engines. No engine code may
    # import or open the large set, its data file, or this module.
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "chessbot"
    forbidden = ("openings_large", "openings.txt", "arena.data", "arena/data")
    sources = [root / "player.py", *(root / "engine").rglob("*.py")]
    if (root / "nn").is_dir():
        sources += list((root / "nn").rglob("*.py"))
    assert len(sources) > 3
    for path in sources:
        text = path.read_text(encoding="utf-8")
        for word in forbidden:
            assert word not in text, f"{path.name} mentions {word}"

"""Tests for scripts/build_puzzles.py, on a tiny hand-made CSV (the real database is not here)."""

from __future__ import annotations

import csv
import importlib.util
import io
import json
from pathlib import Path

import chess
import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_puzzles", ROOT / "scripts" / "build_puzzles.py")
bp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bp)

HEADER = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags"

# Fool's mate: after 1.f3 e5 2.g4 it is Black to move, Qh4#. The database FEN is the position
# before the opponent's move: here White's g4 (so the line is g2g4, d8h4).
FOOL_FEN = "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2"
FOOL_MOVES = "g2g4 d8h4"


def row(pid, themes, rating=1500, pop=95, plays=1000, fen=FOOL_FEN, moves=FOOL_MOVES):
    return f"{pid},{fen},{moves},{rating},75,{pop},{plays},{themes},https://lichess.org/x/{pid},"


def rows(*lines):
    return list(csv.DictReader(io.StringIO("\n".join([HEADER, *lines]))))


def test_every_gap_type_has_a_mapping_and_matches_the_classifier():
    from chessbot.gaps.classify import GAP_TYPES

    assert set(bp.GAP_THEMES) == set(GAP_TYPES) - {"other"}
    assert all(bp.GAP_THEMES[g] for g in bp.GAP_THEMES)


@pytest.mark.parametrize("themes,gap", [
    ("hangingPiece middlegame short", "hung_piece"),
    ("fork middlegame", "missed_tactic"),
    ("pin endgame", "missed_tactic"),
    ("skewer", "missed_tactic"),
    ("discoveredAttack", "missed_tactic"),
    ("mateIn1 short", "king_safety"),
    ("mateIn2", "king_safety"),
    ("kingsideAttack", "king_safety"),
    ("crushing endgame", "threw_away_win"),
    ("opening", "opening_trouble"),
    ("oneMove", "time_trouble"),
    ("endgame", None),
])
def test_theme_mapping(themes, gap):
    assert bp.gap_for(set(themes.split())) == gap


@pytest.mark.parametrize("themes,gap", [
    # Real rows always carry an outcome theme and a length theme; they must not win.
    ("opening advantage short", "opening_trouble"),
    ("opening crushing long", "opening_trouble"),
    ("opening equality short", "opening_trouble"),
    ("opening advantage oneMove", "opening_trouble"),
    ("fork middlegame crushing short", "missed_tactic"),
    ("hangingPiece advantage oneMove", "hung_piece"),
    ("mate mateIn1 oneMove crushing", "king_safety"),
    ("middlegame crushing oneMove", "time_trouble"),
    ("middlegame advantage short", "time_trouble"),
    ("endgame equality oneMove", "time_trouble"),
    ("endgame crushing long", "threw_away_win"),
    ("middlegame advantage veryLong", "threw_away_win"),
    ("promotion advantage oneMove", "threw_away_win"),
    ("endgame equality long", None),
])
def test_outcome_and_length_themes_are_only_a_fallback(themes, gap):
    assert bp.gap_for(set(themes.split())) == gap


def test_a_puzzle_with_themes_of_two_gaps_goes_to_the_first_only():
    chosen, _ = bp.select(rows(row("a", "fork mateIn1 short")))
    assert [p["id"] for p in chosen["missed_tactic"]] == ["a"]
    assert chosen["king_safety"] == [] and chosen["time_trouble"] == []


def test_rating_filter_and_bands():
    lines = [row("lo", "fork", rating=700), row("in1", "fork", rating=1000),
             row("in2", "fork", rating=1399), row("hi", "fork", rating=2300)]
    chosen, stats = bp.select(rows(*lines), min_rating=800, max_rating=2200)
    assert [p["id"] for p in chosen["missed_tactic"]] == ["in1", "in2"]
    assert stats["rating"] == 2
    assert bp.band_of(1437) == 1400 and bp.band_of(1400) == 1400 and bp.band_of(1399) == 1200
    assert bp.band_of(1437, 100) == 1400


def test_quality_filter():
    lines = [row("unpopular", "fork", pop=10), row("rare", "fork", plays=5), row("good", "fork")]
    chosen, stats = bp.select(rows(*lines))
    assert [p["id"] for p in chosen["missed_tactic"]] == ["good"]
    assert stats["quality"] == 2


def test_per_band_keeps_the_most_popular_then_most_played():
    lines = [row("p90", "fork", pop=90), row("p99", "fork", pop=99, plays=200),
             row("p99b", "fork", pop=99, plays=900), row("p95", "fork", pop=95)]
    chosen, _ = bp.select(rows(*lines), per_band=2)
    assert sorted(p["id"] for p in chosen["missed_tactic"]) == ["p99", "p99b"]
    # per band, not per gap: another band has its own quota
    chosen, _ = bp.select(rows(*lines, row("other", "fork", rating=1700)), per_band=2)
    assert sorted(p["id"] for p in chosen["missed_tactic"]) == ["other", "p99", "p99b"]


def test_malformed_and_illegal_rows_are_skipped_and_counted():
    lines = [
        row("ok", "fork"),
        row("short", "fork", moves="g2g4"),            # only one move
        row("odd", "fork", moves="g2g4 d8h4 a2a3"),    # ends on the opponent's side
        row("junk", "fork", moves="g2g4 zzzz"),
        row("badnum", "fork", rating="abc"),
        row("illegal", "fork", moves="g2g4 d8d1"),     # legal-looking UCI, not a legal move
        row("badfen", "fork", fen="not a fen"),
    ]
    chosen, stats = bp.select(rows(*lines))
    assert [p["id"] for p in chosen["missed_tactic"]] == ["ok"]
    assert stats["malformed"] == 4 and stats["illegal"] == 2 and stats["rows"] == 7


def test_a_spare_candidate_replaces_an_illegal_one():
    lines = [row("bad", "fork", pop=99, moves="g2g4 d8d1"), row("good", "fork", pop=90)]
    chosen, _ = bp.select(rows(*lines), per_band=1)
    assert [p["id"] for p in chosen["missed_tactic"]] == ["good"]


def test_selection_is_deterministic_and_independent_of_row_order():
    lines = [row(f"id{i}", "hangingPiece", rating=1000 + i * 37, pop=80 + i % 7) for i in range(30)]
    a, _ = bp.select(rows(*lines), per_band=3)
    b, _ = bp.select(rows(*reversed(lines)), per_band=3)
    assert a == b


def test_written_files(tmp_path):
    src = tmp_path / "db.csv"
    src.write_text("\n".join([HEADER, row("m1", "mateIn1 short", rating=900), row("f1", "fork")]) + "\n")
    out = tmp_path / "out"
    assert bp.main([str(src), "--out", str(out), "--no-themes"]) == 0
    assert sorted(p.name for p in out.iterdir()) == sorted(f"puzzles-{g}.json" for g in bp.GAP_THEMES)
    doc = json.loads((out / "puzzles-king_safety.json").read_text())
    assert doc["gap"] == "king_safety" and doc["license"] == "CC0 1.0" and "CC0" in doc["credit"]
    assert doc["puzzles"] == [{"id": "m1", "fen": FOOL_FEN, "moves": FOOL_MOVES.split(),
                               "rating": 900, "themes": ["mateIn1", "short"]}]
    assert json.loads((out / "puzzles-time_trouble.json").read_text())["puzzles"] == []
    # the same input gives byte-identical files
    first = (out / "puzzles-missed_tactic.json").read_bytes()
    bp.main([str(src), "--out", str(out), "--no-themes"])
    assert (out / "puzzles-missed_tactic.json").read_bytes() == first


def test_stdin_input(tmp_path, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO("\n".join([HEADER, row("f1", "fork")]) + "\n"))
    assert bp.main(["-", "--out", str(tmp_path)]) == 0
    assert json.loads((tmp_path / "puzzles-missed_tactic.json").read_text())["puzzles"][0]["id"] == "f1"


# ---------------------------------------------------------------- the shipped sample


SAMPLE = ROOT / "site" / "data" / "puzzles-sample.json"


def test_sample_file_is_well_formed_and_every_line_is_legal():
    doc = json.loads(SAMPLE.read_text())
    assert doc["sample"] is True and "CC0" in doc["credit"] and doc["credit"].strip()
    assert set(doc["lichess"]) == set(bp.GAP_THEMES)
    seen = set()
    total = 0
    for gap, puzzles in doc["lichess"].items():
        assert puzzles, gap
        for p in puzzles:
            total += 1
            assert p["id"] not in seen
            seen.add(p["id"])
            assert bp.legal_line(p["fen"], p["moves"]), p["id"]
            assert len(p["moves"]) % 2 == 0
            assert bp.gap_for(set(p["themes"])) == gap, p["id"]
            # Shaped like real rows: an outcome theme and a length theme on every puzzle.
            assert set(p["themes"]) & {"advantage", "crushing", "equality"}, p["id"]
            assert set(p["themes"]) & {"oneMove", "short", "long", "veryLong"}, p["id"]
            if any(t in ("mateIn1", "mateIn2") for t in p["themes"]):
                board = chess.Board(p["fen"])
                for uci in p["moves"]:
                    board.push_uci(uci)
                assert board.is_checkmate(), p["id"]
    assert total >= 24
    for gap, items in doc["own"].items():
        assert gap in bp.GAP_THEMES
        for o in items:
            board = chess.Board(o["fen"])
            assert chess.Move.from_uci(o["best"]) in board.legal_moves
            assert chess.Move.from_uci(o["played"]) in board.legal_moves
            assert o["best"] != o["played"]


def test_default_range_covers_bands_600_to_2800():
    assert (bp.MIN_RATING, bp.MAX_RATING) == (600, 2800)
    lines = [HEADER] + [row(f"r{r}", "fork", rating=r) for r in (599, 600, 1450, 2799, 2800, 2801)]
    chosen, _ = bp.select(rows(*lines[1:]))
    assert sorted(p["rating"] for p in chosen["missed_tactic"]) == [600, 1450, 2799, 2800]


def test_files_over_the_size_budget_fail(tmp_path, capsys):
    src = tmp_path / "db.csv"
    src.write_text("\n".join([HEADER, row("f1", "fork")]) + "\n")
    assert bp.main([str(src), "--out", str(tmp_path / "ok")]) == 0
    assert bp.main([str(src), "--out", str(tmp_path / "big"), "--budget-bytes", "10"]) == 1
    assert "over budget" in capsys.readouterr().err


def test_built_files_in_the_site_stay_within_the_budget():
    built = Path(__file__).resolve().parents[1] / "site" / "data" / "puzzles"
    if built.is_dir():
        assert sum(p.stat().st_size for p in built.glob("puzzles-*.json")) <= bp.BUDGET_BYTES
        assert sum(p.stat().st_size for p in built.glob("theme*.json")) <= bp.THEME_BUDGET_BYTES


# ---------------------------------------------------------------- themes (#323)

def test_theme_list_matches_the_page_catalog_and_is_unique():
    import re

    assert len(set(bp.THEMES)) == len(bp.THEMES)
    catalog = (ROOT / "site" / "js" / "puzzles" / "themes.js").read_text(encoding="utf-8")
    assert set(re.findall(r"\['(\w+)', '", catalog)) == set(bp.THEMES)


def test_a_puzzle_goes_into_every_listed_theme_it_has():
    chosen, themed, _, _ = bp.select_all(rows(row("a", "fork mateIn1 backRankMate short extraThemeNobodyListed")))
    assert [p["id"] for p in themed["fork"]] == ["a"]
    assert [p["id"] for p in themed["mateIn1"]] == ["a"] and [p["id"] for p in themed["backRankMate"]] == ["a"]
    assert themed["pin"] == []
    # ... and still to one gap, as before
    assert [p["id"] for p in chosen["missed_tactic"]] == ["a"]


def test_a_row_with_only_a_theme_is_kept_for_the_theme_and_not_for_a_gap():
    chosen, themed, _, stats = bp.select_all(rows(row("e", "rookEndgame equality long")))
    assert [p["id"] for p in themed["rookEndgame"]] == ["e"]
    assert all(not v for v in chosen.values()) and stats["no_theme"] == 0
    *_, stats = bp.select_all(rows(row("n", "endgame equality long")))
    assert stats["no_theme"] == 1


def test_theme_rating_range_and_per_band_quota():
    lines = [row(f"r{r}", "fork", rating=r) for r in (500, 800, 1000, 1010, 1020, 2600, 2900)]
    _, themed, _, stats = bp.select_all(rows(*lines), themes=("fork",), theme_per_band=2, min_rating=3000, max_rating=3100)
    # the 1000 band keeps two of its three (a tie on popularity and plays goes to the higher id)
    assert [p["rating"] for p in themed["fork"]] == [800, 1010, 1020, 2600]
    assert stats["rating"] == 2


def test_theme_selection_is_deterministic_and_independent_of_row_order():
    lines = [row(f"id{i}", "pin", rating=900 + i * 41, pop=80 + i % 9) for i in range(40)]
    a = bp.select_all(rows(*lines), theme_per_band=3)[1]
    b = bp.select_all(rows(*reversed(lines)), theme_per_band=3)[1]
    assert a == b and len(a["pin"]) <= 3 * 11


def test_illegal_lines_never_reach_a_theme_file():
    lines = [row("bad", "fork", pop=99, moves="g2g4 d8d1"), row("good", "fork", pop=90)]
    _, themed, _, _ = bp.select_all(rows(*lines), themes=("fork",), theme_per_band=1)
    assert [p["id"] for p in themed["fork"]] == ["good"]


def test_thumbnail_is_the_position_after_the_setup_move():
    thumb = bp.thumbnail([{"id": "x", "fen": FOOL_FEN, "moves": FOOL_MOVES.split(), "rating": 900}])
    board = chess.Board(FOOL_FEN)
    board.push_uci("g2g4")
    assert thumb == {"fen": board.fen(), "move": "d8h4", "side": "black", "id": "x"}
    assert bp.thumbnail([]) is None


def test_written_theme_files_and_index(tmp_path):
    src = tmp_path / "db.csv"
    src.write_text("\n".join([HEADER, row("m1", "mateIn1 backRankMate short", rating=900),
                              row("f1", "fork", rating=1500)]) + "\n")
    out = tmp_path / "out"
    assert bp.main([str(src), "--out", str(out), "--sample-note", "made up"]) == 0
    names = {p.name for p in out.iterdir()}
    assert {"themes.json", "theme-mateIn1.json", "theme-backRankMate.json", "theme-fork.json"} <= names
    assert "theme-pin.json" not in names  # a theme with no puzzles has no file
    index = json.loads((out / "themes.json").read_text())
    by_id = {e["id"]: e for e in index["themes"]}
    assert index["sample"] is True and index["sampleNote"] == "made up" and "CC0" in index["credit"]
    assert set(by_id) == set(bp.THEMES)
    assert by_id["fork"]["count"] == 1 and by_id["fork"]["min"] == by_id["fork"]["max"] == 1500
    assert by_id["pin"]["count"] == 0 and by_id["pin"]["thumb"] is None
    doc = json.loads((out / "theme-mateIn1.json").read_text())
    assert doc["theme"] == "mateIn1" and doc["puzzles"][0]["moves"] == FOOL_MOVES.split()
    assert " " not in (out / "theme-mateIn1.json").read_text().split('"fen"')[0]  # compact JSON
    first = (out / "theme-fork.json").read_bytes()
    bp.main([str(src), "--out", str(out), "--sample-note", "made up"])
    assert (out / "theme-fork.json").read_bytes() == first


OPENING_ROW = "{id},{fen},{moves},{rating},75,95,1000,{themes},https://lichess.org/x/{id},{tags}"


def opening_row(pid, tags, rating=1500, themes="opening short"):
    return OPENING_ROW.format(id=pid, fen=FOOL_FEN, moves=FOOL_MOVES, rating=rating, themes=themes, tags=tags)


def test_openings_keep_the_biggest_families_and_only_opening_puzzles():
    lines = [opening_row("s1", "Sicilian_Defense Sicilian_Defense_Najdorf_Variation"), opening_row("s2", "Sicilian_Defense", 1700),
             opening_row("q1", "Queens_Gambit_Declined"), opening_row("q2", "Queens_Gambit_Declined"),
             opening_row("r1", "Reti_Opening"), opening_row("late", "Reti_Opening", themes="fork middlegame short"),
             opening_row("none", "")]
    _, themed, opened, _ = bp.select_all(rows(*lines), openings=2)
    assert {tag: [p["id"] for p in ps] for tag, ps in opened.items()} == {
        "Queens_Gambit_Declined": ["q1", "q2"], "Sicilian_Defense": ["s1", "s2"]}
    assert len(themed["opening"]) == 6
    assert bp.select_all(rows(*reversed(lines)), openings=2)[2] == opened
    index = bp.index_document(themed, opened)
    assert index["openings"][0] == {"id": "queens-gambit-declined", "name": "Queens Gambit Declined", "count": 2,
                                    "min": 1500, "max": 1500}


def test_the_russian_game_is_the_petrov():
    _, _, opened, _ = bp.select_all(rows(opening_row("a", "Russian_Game"), opening_row("b", "Petrovs_Defense")))
    assert {tag: [p["id"] for p in ps] for tag, ps in opened.items()} == {"Petrovs_Defense": ["a", "b"]}


def test_the_puzzle_on_a_theme_card_is_not_one_to_solve():
    _, themed, opened, _ = bp.select_all(rows(row("card", "fork pin", rating=1200), row("play", "fork", rating=1500)))
    thumbs = {theme: bp.thumbnail(puzzles) for theme, puzzles in themed.items()}
    bp.hold_out(themed, thumbs, opened)
    assert thumbs["fork"]["id"] == "card" and [p["id"] for p in themed["fork"]] == ["play"]
    assert [p["id"] for p in themed["pin"]] == ["card"]  # its only puzzle stays


def test_stale_theme_files_are_removed_and_no_themes_skips_them(tmp_path):
    src = tmp_path / "db.csv"
    src.write_text("\n".join([HEADER, row("f1", "fork")]) + "\n")
    (tmp_path / "theme-pin.json").write_text("{}")
    (tmp_path / "opening-old.json").write_text("{}")
    assert bp.main([str(src), "--out", str(tmp_path)]) == 0
    assert not (tmp_path / "opening-old.json").exists()
    assert not (tmp_path / "theme-pin.json").exists() and (tmp_path / "theme-fork.json").exists()
    out = tmp_path / "plain"
    assert bp.main([str(src), "--out", str(out), "--no-themes"]) == 0
    assert not (out / "themes.json").exists()


def test_theme_files_over_the_budget_fail(tmp_path, capsys):
    src = tmp_path / "db.csv"
    src.write_text("\n".join([HEADER, row("f1", "fork")]) + "\n")
    assert bp.main([str(src), "--out", str(tmp_path / "big"), "--theme-budget-bytes", "10"]) == 1
    assert "lower --theme-per-band" in capsys.readouterr().err


def test_shipped_theme_files_are_legal_and_consistent():
    built = ROOT / "site" / "data" / "puzzles"
    index = json.loads((built / "themes.json").read_text())
    assert set(e["id"] for e in index["themes"]) == set(bp.THEMES)
    for entry in index["themes"]:
        if not entry["count"]:
            assert not (built / f"theme-{entry['id']}.json").exists()
            continue
        doc = json.loads((built / f"theme-{entry['id']}.json").read_text())
        assert doc["theme"] == entry["id"] and len(doc["puzzles"]) == entry["count"]
        ratings = [p["rating"] for p in doc["puzzles"]]
        assert ratings == sorted(ratings) and (ratings[0], ratings[-1]) == (entry["min"], entry["max"])
        for p in doc["puzzles"]:
            assert bp.legal_line(p["fen"], p["moves"]) and len(p["moves"]) % 2 == 0, p["id"]
            assert entry["id"] in p["themes"] or p["id"].startswith("s-"), p["id"]
        board = chess.Board(entry["thumb"]["fen"])
        assert chess.Move.from_uci(entry["thumb"]["move"]) in board.legal_moves
    assert index["sample"] is False and "CC0" in index["credit"]
    assert sum(e["count"] for e in index["themes"]) > 40_000
    shown = {e["thumb"]["id"] for e in index["themes"]}
    assert len(index["openings"]) == bp.OPENINGS
    for entry in index["openings"]:
        doc = json.loads((built / f"opening-{entry['id']}.json").read_text())
        assert doc["opening"] == entry["id"] and len(doc["puzzles"]) == entry["count"]
        assert not shown & {p["id"] for p in doc["puzzles"]}

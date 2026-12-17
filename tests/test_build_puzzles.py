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
    assert bp.main([str(src), "--out", str(out)]) == 0
    assert sorted(p.name for p in out.iterdir()) == sorted(f"puzzles-{g}.json" for g in bp.GAP_THEMES)
    doc = json.loads((out / "puzzles-king_safety.json").read_text())
    assert doc["gap"] == "king_safety" and doc["license"] == "CC0 1.0" and "CC0" in doc["credit"]
    assert doc["puzzles"] == [{"id": "m1", "fen": FOOL_FEN, "moves": FOOL_MOVES.split(),
                               "rating": 900, "themes": ["mateIn1", "short"]}]
    assert json.loads((out / "puzzles-time_trouble.json").read_text())["puzzles"] == []
    # the same input gives byte-identical files
    first = (out / "puzzles-missed_tactic.json").read_bytes()
    bp.main([str(src), "--out", str(out)])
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
        assert sum(p.stat().st_size for p in built.glob("*.json")) <= bp.BUDGET_BYTES

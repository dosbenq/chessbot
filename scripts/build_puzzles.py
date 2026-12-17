"""Build the per-gap puzzle files for the gap-finding site from the Lichess puzzle database.

    zstd -d lichess_db_puzzle.csv.zst                      # once; Python 3.12 has no zstd reader
    uv run python scripts/build_puzzles.py lichess_db_puzzle.csv --out site/data/puzzles
    zstdcat lichess_db_puzzle.csv.zst | uv run python scripts/build_puzzles.py - --out site/data/puzzles

The database (https://database.lichess.org/#puzzles, CC0) is far too large to ship
and is never downloaded here: this script reads a local file (or ``-`` for standard
input) and writes one small JSON file per gap type, ``puzzles-<gap>.json``, that
``site/puzzles.html`` loads. Only the puzzle *page* uses them, to give a player
practice on a gap; nothing here is read by the engine when it chooses a move.

Each CSV row is ``PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,
Themes,GameUrl,OpeningTags``. ``FEN`` is the position before the opponent's last
move, ``Moves`` are UCI moves: the first is that opponent move, then the solver's
move, the reply, and so on.

Which puzzles a gap gets
------------------------
* **Themes.** Each gap type is mapped to Lichess themes (``GAP_THEMES`` below). A
  puzzle goes to the *first* gap, in the order of that table, that shares a
  *specific* theme with it, so a file never repeats a puzzle that another gap's
  file has. Every real row also carries an outcome theme (``advantage``,
  ``crushing``, ``equality``) and a length theme (``oneMove``, ``short``, ...);
  those are only a fallback (``FALLBACK_THEMES``), used when no specific theme
  matched, so they cannot pull an opening or a fork puzzle away from its gap.
* **Rating.** Only puzzles rated between ``--min-rating`` and ``--max-rating``,
  then grouped in bands ``--band-width`` points wide (1200 to 1399, and so on).
* **Quality.** At least ``--min-popularity`` (Lichess's own like score, -100 to 100)
  and ``--min-plays`` plays.
* **Choice.** Per gap and band, the ``--per-band`` best: most popular first, then
  most played, then the higher id. The line is replayed with python-chess and a
  puzzle that is not legal is skipped, so the same input always gives the same
  files and every line in them is legal.
"""

from __future__ import annotations

import argparse
import csv
import heapq
import json
import re
import sys
from pathlib import Path

import chess

#: Gap type -> Lichess puzzle themes (https://lichess.org/training/themes), in the order in
#: which a puzzle with themes of several gaps is given to one of them. The gap types are
#: those of chessbot/gaps/classify.py (without ``other``).
GAP_THEMES: dict[str, tuple[str, ...]] = {
    "hung_piece": ("hangingPiece", "trappedPiece", "capturingDefender"),
    "missed_tactic": ("fork", "pin", "skewer", "discoveredAttack", "doubleCheck", "attraction"),
    "king_safety": ("mateIn1", "mateIn2", "kingsideAttack", "queensideAttack", "attackingF2F7"),
    "threw_away_win": ("promotion", "defensiveMove", "quietMove", "advantage", "crushing"),
    "opening_trouble": ("opening",),
    # With seconds left only the quick things get played: one-move and short puzzles.
    "time_trouble": ("oneMove", "short"),
}

#: Themes that nearly every real puzzle has (outcome and length), so they only count when
#: no specific theme of any gap matched. Tried in this order: a one-move or short puzzle
#: is a time-trouble puzzle, a long one with an advantage is a won position to convert.
FALLBACK_THEMES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("time_trouble", ("oneMove", "short")),
    ("threw_away_win", ("advantage", "crushing")),
)

SOURCE = "Lichess puzzle database"
SOURCE_URL = "https://database.lichess.org/#puzzles"
LICENSE = "CC0 1.0"
CREDIT = "Puzzles from the Lichess puzzle database (https://database.lichess.org/#puzzles), released under CC0."

UCI = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
MIN_RATING, MAX_RATING, BAND_WIDTH = 600, 2800, 200
PER_BAND, MIN_POPULARITY, MIN_PLAYS = 20, 80, 100
#: The files are shipped with the site, so together they stay small (about 2 MB). One puzzle is
#: about 300 bytes of JSON, so 6 gaps x 11 bands x 20 puzzles is about 0.4 MB; raise --per-band
#: to use more of the budget. The script stops with an error when the files exceed --budget-bytes.
BUDGET_BYTES = 2_000_000
SPARE = 4  # candidates kept per slot beyond --per-band, in case some fail the legality replay


def gap_for(themes: set[str]) -> str | None:
    """The gap for ``themes``: the first gap with a specific theme, else a fallback gap."""
    fallback = {gap: set(names) for gap, names in FALLBACK_THEMES}
    for gap, mapped in GAP_THEMES.items():
        if themes.intersection(set(mapped) - fallback.get(gap, set())):
            return gap
    for gap, names in FALLBACK_THEMES:
        if themes.intersection(names):
            return gap
    return None


def band_of(rating: int, width: int = BAND_WIDTH) -> int:
    """The bottom of the band a rating falls in: 1437 with width 200 -> 1400."""
    return rating // width * width


def legal_line(fen: str, moves: list[str]) -> bool:
    """True when ``fen`` is a valid position and ``moves`` can be played from it, in order."""
    try:
        board = chess.Board(fen)
        if not board.is_valid():
            return False
        for uci in moves:
            move = chess.Move.from_uci(uci)
            if move not in board.legal_moves:
                return False
            board.push(move)
    except ValueError:
        return False
    return True


def parse_row(row: dict[str, str]) -> dict | None:
    """One CSV row as a puzzle record, or None when it is malformed."""
    try:
        moves = row["Moves"].split()
        puzzle = {
            "id": row["PuzzleId"].strip(),
            "fen": row["FEN"].strip(),
            "moves": moves,
            "rating": int(row["Rating"]),
            "themes": row["Themes"].split(),
            "popularity": int(row["Popularity"]),
            "plays": int(row["NbPlays"]),
        }
    except (KeyError, ValueError, AttributeError):
        return None
    # The line is the opponent's setup move, then the solver's answer, and so on, so it ends
    # on the solver's move: an even number of moves, at least two. An odd length is malformed.
    if not puzzle["id"] or len(moves) < 2 or len(moves) % 2 or not all(UCI.match(m) for m in moves):
        return None
    return puzzle


def select(rows, *, min_rating=MIN_RATING, max_rating=MAX_RATING, band_width=BAND_WIDTH,
           per_band=PER_BAND, min_popularity=MIN_POPULARITY, min_plays=MIN_PLAYS) -> tuple[dict, dict]:
    """Choose puzzles from ``rows`` (dicts, as csv.DictReader gives them).

    Returns ``(chosen, stats)``: ``chosen`` maps each gap to a list of puzzle records sorted by
    rating then id, ``stats`` counts the rows read and why rows were left out.
    """
    stats = {"rows": 0, "malformed": 0, "no_theme": 0, "rating": 0, "quality": 0, "illegal": 0}
    # (gap, band) -> min-heap of (popularity, plays, id, puzzle): the worst kept candidate is on top.
    keep = per_band + SPARE
    slots: dict[tuple[str, int], list] = {}
    for row in rows:
        stats["rows"] += 1
        puzzle = parse_row(row)
        if puzzle is None:
            stats["malformed"] += 1
            continue
        gap = gap_for(set(puzzle["themes"]))
        if gap is None:
            stats["no_theme"] += 1
            continue
        if not min_rating <= puzzle["rating"] <= max_rating:
            stats["rating"] += 1
            continue
        if puzzle["popularity"] < min_popularity or puzzle["plays"] < min_plays:
            stats["quality"] += 1
            continue
        heap = slots.setdefault((gap, band_of(puzzle["rating"], band_width)), [])
        entry = (puzzle["popularity"], puzzle["plays"], puzzle["id"], puzzle)
        if len(heap) < keep:
            heapq.heappush(heap, entry)
        else:
            heapq.heappushpop(heap, entry)

    chosen: dict[str, list[dict]] = {gap: [] for gap in GAP_THEMES}
    for (gap, _band), heap in sorted(slots.items()):
        taken = 0
        for *_, puzzle in sorted(heap, key=lambda e: e[:3], reverse=True):
            if taken == per_band:
                break
            if not legal_line(puzzle["fen"], puzzle["moves"]):
                stats["illegal"] += 1
                continue
            chosen[gap].append(puzzle)
            taken += 1
    for puzzles in chosen.values():
        puzzles.sort(key=lambda p: (p["rating"], p["id"]))
    return chosen, stats


def public(puzzle: dict) -> dict:
    """The fields the page reads."""
    return {key: puzzle[key] for key in ("id", "fen", "moves", "rating", "themes")}


def document(gap: str, puzzles: list[dict], *, band_width: int = BAND_WIDTH) -> dict:
    """The JSON file for one gap."""
    return {
        "format": 1,
        "gap": gap,
        "themes": list(GAP_THEMES[gap]),
        "source": SOURCE,
        "sourceUrl": SOURCE_URL,
        "license": LICENSE,
        "credit": CREDIT,
        "bandWidth": band_width,
        "puzzles": [public(p) for p in puzzles],
    }


def write_files(chosen: dict[str, list[dict]], out: Path, *, band_width: int = BAND_WIDTH) -> list[Path]:
    """Write ``puzzles-<gap>.json`` for every gap into ``out``; returns the paths."""
    out.mkdir(parents=True, exist_ok=True)
    paths = []
    for gap, puzzles in chosen.items():
        path = out / f"puzzles-{gap}.json"
        path.write_text(json.dumps(document(gap, puzzles, band_width=band_width), indent=1) + "\n",
                        encoding="utf-8")
        paths.append(path)
    return paths


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("input", help="the decompressed lichess_db_puzzle.csv, or - for standard input")
    ap.add_argument("--out", required=True, type=Path, help="folder for the puzzles-<gap>.json files")
    ap.add_argument("--min-rating", type=int, default=MIN_RATING)
    ap.add_argument("--max-rating", type=int, default=MAX_RATING)
    ap.add_argument("--band-width", type=int, default=BAND_WIDTH)
    ap.add_argument("--per-band", type=int, default=PER_BAND, help="puzzles per gap and rating band")
    ap.add_argument("--min-popularity", type=int, default=MIN_POPULARITY)
    ap.add_argument("--min-plays", type=int, default=MIN_PLAYS)
    ap.add_argument("--budget-bytes", type=int, default=BUDGET_BYTES,
                    help="fail when the written files are larger than this in total")
    args = ap.parse_args(argv)
    if args.band_width < 1 or args.per_band < 1:
        ap.error("--band-width and --per-band must be at least 1")

    handle = sys.stdin if args.input == "-" else open(args.input, newline="", encoding="utf-8")
    with handle:
        chosen, stats = select(
            csv.DictReader(handle), min_rating=args.min_rating, max_rating=args.max_rating,
            band_width=args.band_width, per_band=args.per_band,
            min_popularity=args.min_popularity, min_plays=args.min_plays)
    paths = write_files(chosen, args.out, band_width=args.band_width)
    print(f"read {stats['rows']} rows; left out: {stats['malformed']} malformed, "
          f"{stats['no_theme']} without a mapped theme, {stats['rating']} outside the rating range, "
          f"{stats['quality']} below the popularity or plays minimum, {stats['illegal']} illegal lines")
    for gap, path in zip(chosen, paths):
        print(f"{path}: {len(chosen[gap])} puzzles")
    total = sum(p.stat().st_size for p in paths)
    print(f"total {total} bytes (budget {args.budget_bytes})")
    if total > args.budget_bytes:
        print("over budget: lower --per-band", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

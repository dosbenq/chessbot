"""Build the per-gap and per-theme puzzle files for the gap-finding site from the Lichess puzzle database.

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

Themes (the "Themes" tab of the page)
-------------------------------------
Besides the per-gap files the script writes one file per Lichess theme, ``theme-<id>.json``
(``THEMES`` below), and an index, ``themes.json``, which the page reads first (counts, the rating
range of each theme and one small position per theme for its thumbnail). A puzzle goes into the
file of *every* listed theme it has; for each theme the ``--theme-per-band`` best of every rating
band between ``--theme-min-rating`` and ``--theme-max-rating`` are kept (same popularity and plays
minimums, same order, same legality replay). The files are loaded one at a time, only when a theme
is opened, and are written without whitespace; together they stay under ``--theme-budget-bytes``.
Openings
--------
``opening-<family>.json`` holds puzzles that came up in one opening family (the first word of the row's
``OpeningTags``, for rows with the ``opening`` theme), so a player whose mistakes come from the Sicilian
gets Sicilian positions. The ``--openings`` families with the most puzzles get a file, with the
``--opening-per-band`` best of every rating band; ``themes.json`` lists them under ``openings``. The ids are the
family slugs of ``site/js/openings/names.js``.
``--no-themes`` skips the theme and opening files, ``--sample-note`` marks a build from made-up input as a sample.
"""

from __future__ import annotations

import argparse
import csv
import heapq
import json
import re
import sys
from collections import Counter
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

#: Families Lichess tags under two names, as the site names them (site/data/openings/names.js).
FAMILY_ALIASES = {"Russian_Game": "Petrovs_Defense"}

SOURCE = "Lichess puzzle database"
SOURCE_URL = "https://database.lichess.org/#puzzles"
LICENSE = "CC0 1.0"
CREDIT = "Puzzles from the Lichess puzzle database (https://database.lichess.org/#puzzles), released under CC0."

SAMPLE_CREDIT = ("Puzzle format, theme names and rating scale follow the Lichess puzzle database "
                 "(https://database.lichess.org/#puzzles), released under CC0. These sample puzzles were generated "
                 "for this repository.")

UCI = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
MIN_RATING, MAX_RATING, BAND_WIDTH = 600, 2800, 200
PER_BAND, MIN_POPULARITY, MIN_PLAYS = 60, 80, 100
#: The files are shipped with the site, so together they stay small (about 2 MB). One puzzle is
#: about 300 bytes of JSON, so 6 gaps x 11 bands x 60 puzzles is about 1.2 MB. The script stops with an error when the files exceed --budget-bytes.
BUDGET_BYTES = 2_000_000
SPARE = 4  # candidates kept per slot beyond --per-band, in case some fail the legality replay


#: The Lichess themes the Themes tab offers, in the order of the grid (https://lichess.org/training/themes).
THEMES: tuple[str, ...] = (
    "mateIn1", "mateIn2", "mateIn3", "mateIn4", "backRankMate", "smotheredMate", "anastasiaMate", "arabianMate",
    "hookMate", "bodenMate", "doubleBishopMate", "dovetailMate", "epauletteMate", "operaMate",
    "fork", "pin", "skewer", "discoveredAttack", "discoveredCheck", "doubleCheck", "xRayAttack", "interference",
    "deflection", "attraction", "clearance", "intermezzo", "sacrifice", "capturingDefender",
    "hangingPiece", "trappedPiece", "exposedKing", "quietMove", "zugzwang", "defensiveMove",
    "kingsideAttack", "queensideAttack", "attackingF2F7", "opening",
    "promotion", "advancedPawn", "underPromotion", "enPassant",
    "pawnEndgame", "rookEndgame", "bishopEndgame", "knightEndgame", "queenEndgame", "queenRookEndgame",
)
THEME_MIN_RATING, THEME_MAX_RATING, THEME_BAND_WIDTH, THEME_PER_BAND = 600, 2800, 200, 100
#: Opening families that get a file, and how many puzzles each keeps per rating band.
OPENINGS, OPENING_PER_BAND = 40, 12
#: All the theme and opening files together. The page reads one theme's file at a time (about 200 KB, a third of
#: that compressed on the way), so this bounds the repository, not what a visitor downloads.
THEME_BUDGET_BYTES = 12_000_000
#: The rating the thumbnail puzzle of a theme is chosen near: short, plain and not a beginner's.
THUMB_RATING = 1200
SAMPLE_NOTE = ("Sample data: these puzzles were generated for this repository (not taken from the Lichess database), "
               "and their ratings are estimates.")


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
            "family": ((row.get("OpeningTags") or "").split() or [""])[0],
        }
    except (KeyError, ValueError, AttributeError):
        return None
    puzzle["family"] = FAMILY_ALIASES.get(puzzle["family"], puzzle["family"])
    # The line is the opponent's setup move, then the solver's answer, and so on, so it ends
    # on the solver's move: an even number of moves, at least two. An odd length is malformed.
    if not puzzle["id"] or len(moves) < 2 or len(moves) % 2 or not all(UCI.match(m) for m in moves):
        return None
    return puzzle


def select(rows, **kwargs) -> tuple[dict, dict]:
    """Choose the per-gap puzzles from ``rows`` (dicts, as csv.DictReader gives them).

    Returns ``(chosen, stats)``: ``chosen`` maps each gap to a list of puzzle records sorted by
    rating then id, ``stats`` counts the rows read and why rows were left out.
    """
    chosen, _themed, _opened, stats = select_all(rows, themes=(), **kwargs)
    return chosen, stats


def select_all(rows, *, themes=THEMES, min_rating=MIN_RATING, max_rating=MAX_RATING, band_width=BAND_WIDTH,
               per_band=PER_BAND, min_popularity=MIN_POPULARITY, min_plays=MIN_PLAYS,
               theme_min_rating=THEME_MIN_RATING, theme_max_rating=THEME_MAX_RATING,
               theme_band_width=THEME_BAND_WIDTH, theme_per_band=THEME_PER_BAND,
               openings=OPENINGS, opening_per_band=OPENING_PER_BAND) -> tuple[dict, dict, dict, dict]:
    """One pass over ``rows`` for every kind of file: ``(chosen, themed, opened, stats)``.

    ``chosen`` is as in :func:`select`; ``themed`` maps each of ``themes`` to its puzzle records
    sorted by rating then id, and ``opened`` maps the tags of the ``openings`` families with the most
    puzzles (most first) to theirs; it is empty when ``themes`` is. A row is left out only when it fits neither a gap nor a theme.
    """
    stats = {"rows": 0, "malformed": 0, "no_theme": 0, "rating": 0, "quality": 0, "illegal": 0}
    wanted = set(themes)
    # (kind, name, band) -> min-heap of (popularity, plays, id, puzzle): the worst kept candidate is on top.
    slots: dict[tuple[str, str, int], list] = {}
    families: Counter[str] = Counter()

    def offer(key, puzzle, keep):
        heap = slots.setdefault(key, [])
        entry = (puzzle["popularity"], puzzle["plays"], puzzle["id"], puzzle)
        if len(heap) < keep:
            heapq.heappush(heap, entry)
        else:
            heapq.heappushpop(heap, entry)

    for row in rows:
        stats["rows"] += 1
        puzzle = parse_row(row)
        if puzzle is None:
            stats["malformed"] += 1
            continue
        names = set(puzzle["themes"])
        gap = gap_for(names)
        mine = [t for t in themes if t in names] if wanted else []
        if gap is None and not mine:
            stats["no_theme"] += 1
            continue
        for_gap = gap is not None and min_rating <= puzzle["rating"] <= max_rating
        for_themes = mine if theme_min_rating <= puzzle["rating"] <= theme_max_rating else []
        if not for_gap and not for_themes:
            stats["rating"] += 1
            continue
        if puzzle["popularity"] < min_popularity or puzzle["plays"] < min_plays:
            stats["quality"] += 1
            continue
        if for_gap:
            offer(("gap", gap, band_of(puzzle["rating"], band_width)), puzzle, per_band + SPARE)
        for theme in for_themes:
            offer(("theme", theme, band_of(puzzle["rating"], theme_band_width)), puzzle, theme_per_band + SPARE)
        if wanted and "opening" in names and puzzle["family"] and theme_min_rating <= puzzle["rating"] <= theme_max_rating:
            families[puzzle["family"]] += 1
            offer(("opening", puzzle["family"], band_of(puzzle["rating"], theme_band_width)), puzzle,
                  opening_per_band + SPARE)

    chosen: dict[str, list[dict]] = {gap: [] for gap in GAP_THEMES}
    themed: dict[str, list[dict]] = {theme: [] for theme in themes}
    # The most puzzles first; the name breaks a tie, so the row order never matters.
    top = sorted(families, key=lambda f: (-families[f], f))[:openings]
    opened: dict[str, list[dict]] = {family: [] for family in top}
    into = {"gap": (chosen, per_band), "theme": (themed, theme_per_band), "opening": (opened, opening_per_band)}
    for (kind, name, _band), heap in sorted(slots.items(), key=lambda item: item[0]):
        group, quota = into[kind]
        if name not in group:
            continue
        taken = 0
        for *_, puzzle in sorted(heap, key=lambda e: e[:3], reverse=True):
            if taken == quota:
                break
            if not legal_line(puzzle["fen"], puzzle["moves"]):
                stats["illegal"] += 1
                continue
            group[name].append(puzzle)
            taken += 1
    for group in (chosen, themed, opened):
        for puzzles in group.values():
            puzzles.sort(key=lambda p: (p["rating"], p["id"]))
    return chosen, themed, opened, stats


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
        path.write_text(dump(document(gap, puzzles, band_width=band_width)), encoding="utf-8")
        paths.append(path)
    return paths


def thumbnail(puzzles: list[dict]) -> dict | None:
    """The small position that stands for a theme in the grid.

    The puzzle nearest ``THUMB_RATING`` (fewest moves, then lowest id, on a tie): its position once the
    opponent's setup move is played, the solver's first move, and the colour that plays it.
    """
    for puzzle in sorted(puzzles, key=lambda p: (abs(p["rating"] - THUMB_RATING), len(p["moves"]), p["id"])):
        board = chess.Board(puzzle["fen"])
        board.push_uci(puzzle["moves"][0])
        return {"fen": board.fen(), "move": puzzle["moves"][1], "side": "white" if board.turn else "black",
                "id": puzzle["id"]}
    return None


def theme_document(theme: str, puzzles: list[dict], *, band_width: int = THEME_BAND_WIDTH) -> dict:
    """The JSON file for one theme."""
    return {
        "format": 1,
        "theme": theme,
        "bandWidth": band_width,
        "puzzles": [public(p) for p in puzzles],
    }


def hold_out(themed: dict[str, list[dict]], thumbs: dict[str, dict | None], *groups: dict[str, list[dict]]) -> None:
    """Take the thumbnail puzzles out of every list, in place: their card draws the answer.

    A theme keeps its thumbnail puzzle when it has no other puzzle.
    """
    shown = {thumb["id"] for thumb in thumbs.values() if thumb}
    for group in (themed, *groups):
        for name, puzzles in group.items():
            rest = [p for p in puzzles if p["id"] not in shown]
            if rest:
                group[name] = rest


def family_id(tag: str) -> str:
    """``Queens_Gambit_Declined`` -> ``queens-gambit-declined``, as ``slug`` in site/js/openings/names.js."""
    return re.sub(r"[^a-z0-9]+", "-", tag.lower().replace("'", "")).strip("-")


def index_document(themed: dict[str, list[dict]], opened: dict[str, list[dict]] | None = None,
                   thumbs: dict[str, dict | None] | None = None, *, sample_note: str = "",
                   band_width: int = THEME_BAND_WIDTH) -> dict:
    """``themes.json``: what the Themes tab needs before any theme file is loaded."""
    entries = []
    for theme, puzzles in themed.items():
        entries.append({
            "id": theme,
            "count": len(puzzles),
            "min": puzzles[0]["rating"] if puzzles else None,
            "max": puzzles[-1]["rating"] if puzzles else None,
            "thumb": thumbs[theme] if thumbs else thumbnail(puzzles),
        })
    return {
        "format": 1,
        "source": SOURCE,
        "sourceUrl": SOURCE_URL,
        "license": LICENSE,
        "credit": SAMPLE_CREDIT if sample_note else CREDIT,
        "sample": bool(sample_note),
        "sampleNote": sample_note,
        "bandWidth": band_width,
        "themes": entries,
        "openings": [{"id": family_id(tag), "name": tag.replace("_", " "), "count": len(puzzles),
                      "min": puzzles[0]["rating"], "max": puzzles[-1]["rating"]}
                     for tag, puzzles in (opened or {}).items() if puzzles],
    }


def dump(doc: dict) -> str:
    """Compact JSON (no spaces), for the theme files: there are many puzzles in them."""
    return json.dumps(doc, separators=(",", ":"), ensure_ascii=False) + "\n"


def write_theme_files(themed: dict[str, list[dict]], out: Path, opened: dict[str, list[dict]] | None = None,
                      thumbs: dict[str, dict | None] | None = None, *, sample_note: str = "",
                      band_width: int = THEME_BAND_WIDTH) -> list[Path]:
    """Write ``themes.json``, ``theme-<id>.json`` and ``opening-<id>.json`` (an empty one has no file)."""
    out.mkdir(parents=True, exist_ok=True)
    for stale in [*out.glob("theme-*.json"), *out.glob("opening-*.json")]:
        stale.unlink()
    paths = []
    for theme, puzzles in themed.items():
        if not puzzles:
            continue
        path = out / f"theme-{theme}.json"
        path.write_text(dump(theme_document(theme, puzzles, band_width=band_width)), encoding="utf-8")
        paths.append(path)
    for tag, puzzles in (opened or {}).items():
        if not puzzles:
            continue
        path = out / f"opening-{family_id(tag)}.json"
        path.write_text(dump({"format": 1, "opening": family_id(tag), "bandWidth": band_width,
                              "puzzles": [public(p) for p in puzzles]}), encoding="utf-8")
        paths.append(path)
    index = out / "themes.json"
    index.write_text(dump(index_document(themed, opened, thumbs, sample_note=sample_note, band_width=band_width)), encoding="utf-8")
    return [index, *paths]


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
                    help="fail when the per-gap files are larger than this in total")
    ap.add_argument("--no-themes", action="store_true", help="write only the per-gap files")
    ap.add_argument("--theme-min-rating", type=int, default=THEME_MIN_RATING)
    ap.add_argument("--theme-max-rating", type=int, default=THEME_MAX_RATING)
    ap.add_argument("--theme-band-width", type=int, default=THEME_BAND_WIDTH)
    ap.add_argument("--theme-per-band", type=int, default=THEME_PER_BAND, help="puzzles per theme and rating band")
    ap.add_argument("--openings", type=int, default=OPENINGS, help="opening families that get a file (0 for none)")
    ap.add_argument("--opening-per-band", type=int, default=OPENING_PER_BAND,
                    help="puzzles per opening family and rating band")
    ap.add_argument("--theme-budget-bytes", type=int, default=THEME_BUDGET_BYTES,
                    help="fail when the theme files (and themes.json) are larger than this in total")
    ap.add_argument("--sample-note", default="",
                    help="say in themes.json that the input is made-up sample data, with this sentence")
    args = ap.parse_args(argv)
    if min(args.band_width, args.per_band, args.theme_band_width, args.theme_per_band, args.opening_per_band) < 1:
        ap.error("the band widths and the per-band counts must be at least 1")

    handle = sys.stdin if args.input == "-" else open(args.input, newline="", encoding="utf-8")
    with handle:
        chosen, themed, opened, stats = select_all(
            csv.DictReader(handle), themes=() if args.no_themes else THEMES,
            min_rating=args.min_rating, max_rating=args.max_rating,
            band_width=args.band_width, per_band=args.per_band,
            min_popularity=args.min_popularity, min_plays=args.min_plays,
            theme_min_rating=args.theme_min_rating, theme_max_rating=args.theme_max_rating,
            theme_band_width=args.theme_band_width, theme_per_band=args.theme_per_band,
            openings=args.openings, opening_per_band=args.opening_per_band)
    thumbs = {theme: thumbnail(puzzles) for theme, puzzles in themed.items()}
    hold_out(themed, thumbs, chosen, opened)
    paths = write_files(chosen, args.out, band_width=args.band_width)
    print(f"read {stats['rows']} rows; left out: {stats['malformed']} malformed, "
          f"{stats['no_theme']} without a mapped theme, {stats['rating']} outside the rating range, "
          f"{stats['quality']} below the popularity or plays minimum, {stats['illegal']} illegal lines")
    for gap, path in zip(chosen, paths):
        print(f"{path}: {len(chosen[gap])} puzzles")
    total = sum(p.stat().st_size for p in paths)
    print(f"total {total} bytes (budget {args.budget_bytes})")
    status = 0
    if total > args.budget_bytes:
        print("over budget: lower --per-band", file=sys.stderr)
        status = 1
    if not args.no_themes:
        theme_paths = write_theme_files(themed, args.out, opened, thumbs, sample_note=args.sample_note,
                                        band_width=args.theme_band_width)
        for theme, puzzles in themed.items():
            print(f"theme {theme}: {len(puzzles)} puzzles")
        theme_total = sum(p.stat().st_size for p in theme_paths)
        print(f"openings: {', '.join(f'{family_id(tag)} {len(puzzles)}' for tag, puzzles in opened.items())}")
        every = {p["id"] for group in (chosen, themed, opened) for puzzles in group.values() for p in puzzles}
        print(f"{len(every)} different puzzles in all files; {len(theme_paths) - 1} theme and opening files, "
              f"total {theme_total} bytes (budget {args.theme_budget_bytes})")
        if theme_total > args.theme_budget_bytes:
            print("over budget: lower --theme-per-band", file=sys.stderr)
            status = 1
    return status


if __name__ == "__main__":
    raise SystemExit(main())

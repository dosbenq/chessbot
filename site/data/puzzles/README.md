# Puzzle files

Built by `scripts/build_puzzles.py` from the **Lichess puzzle database** (<https://database.lichess.org/#puzzles>,
licence **CC0 1.0**), downloaded 2026-12-21: 6,217,718 puzzles in, 42,699 different ones kept, 12.7 MB in all.

| File | Holds |
|---|---|
| `themes.json` | the index, read first: count, rating range and thumbnail of each theme; the opening families |
| `theme-<id>.json` | one Lichess theme: up to 100 puzzles for every 200 rating points from 600 to 2800 |
| `opening-<family>.json` | puzzles from one opening family: up to 12 per 200 points, for the 40 families with the most |
| `puzzles-<gap>.json` | one gap type of the report: up to 60 per 200 points |

A page reads only the files it needs, about 60 KB each once compressed. Within a band the most popular puzzles are kept
(popularity at least 80, at least 100 plays), and every line is replayed for legality. The puzzle drawn on a theme's
card is left out of all the lists, because the card shows its answer. Lichess checked the solutions with
Stockfish; they are not checked again here. Nothing here is read by the engine when it chooses a move.

## Rebuilding

```sh
curl -O https://database.lichess.org/lichess_db_puzzle.csv.zst       # about 300 MB
zstd -d lichess_db_puzzle.csv.zst
uv run python scripts/build_puzzles.py lichess_db_puzzle.csv --out site/data/puzzles     # about 90 seconds
git add -f site/data/puzzles/*.json
```

The same input gives the same files. `site/data/` is git-ignored, hence `-f`. The script fails when the files pass their budgets.

`scripts/make_theme_sample.py` and `scripts/verify_puzzles.py` made and checked the generated sample that was shipped
before these files; they are not needed for a rebuild.

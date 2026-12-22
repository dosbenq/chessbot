# Puzzles matched to your gaps

## For you

The page opens on a set of 10 database puzzles chosen for the player (`foryou.js`, `log.js`; no engine, no network
beyond the puzzle files). Two kinds of evidence decide the themes:

* **Games.** Every flagged move in the stored results is typed by `report/mistakes.js`, the same typing as the report's
  "Your mistakes by type" (not the headline gaps of `gaps/classify.js`, which count differently). Each type points at
  the themes that train it (`themesFor`) and carries the points it cost. A move of type "other" counts at half its
  cost, and only for what the board still shows: an ending (its endgame theme) or a quiet better move (`quietMove`).
  Any other "other" move is left out rather than guessed at. The sample report is never used.
* **Puzzles.** Each finished database puzzle, from any tab, is logged in `gf-puzzle-log` (the newest 800). From 3
  puzzles on, a theme's newest 30 results are compared with what is expected of the player on puzzles of those
  ratings. Clearly fewer clean solves than expected (at their overall level or their rating, whichever is higher) add the theme; clearly
  more than their rating suggests take away up to two thirds of the weight its games gave it.

At most 5 themes make a set, in proportion to weight, no theme more than 4 of 10 unless there are too few themes. Puzzles start
100 under the player's level in the theme. Puzzles done before are left out; when a theme runs out the others fill its
places, and only when all have run out do they come round again, which the page says. The idea is named
only after the puzzle, with the reason it was picked. Opening mistakes use the puzzles of the player's own opening
family when there is a file for it. When nothing points at a theme the set is a warm-up over ten common ideas. These numbers
are first choices, not tuned on real players.

Issue #214 (story CB-21). Finding a gap is not enough; the site turns each one into
practice. `site/puzzles.html` has two kinds of puzzle for every gap type:

1. **From your own mistakes.** The position before a flagged move, with the engine's
   move from the gap analysis as the answer. After you solve one, the page shows the
   move you played in the game and the classifier's reason, word for word, with the
   two moves as arrows (green: the engine's, red: yours). Only the engine's move is
   accepted, so a different good move is told "the engine prefers a different move".
2. **From the Lichess puzzle database.** `scripts/build_puzzles.py` turns the database
   into one small file per gap. Puzzles are chosen near your rating band.

Nothing here is used by the engine to choose a move (AGENTS.md, fair play): the
puzzles are data for a page, not an opening book or a table of moves.

## The page

```sh
python -m http.server -d site 8000        # ES modules need http, not file://
# open http://localhost:8000/puzzles.html?gap=hung_piece
```

| Parameter | Meaning |
|---|---|
| `tab` | `you` (the default when nothing else is asked for), `gaps` or `themes` |
| `gap` | `hung_piece`, `missed_tactic`, `king_safety`, `threw_away_win`, `opening_trouble`, `time_trouble` (default `hung_piece`) |
| `source` | `own` (your flagged moves) or `lichess`; default `own` while the gap has new ones |
| `band` | override the rating the band starts at (normally taken from your stored results, else 1450) |
| `n` | start at the n-th puzzle, or at the first new one when that comes later (the page keeps `gap`, `source` and `n` in the address) |
| `again=1` | ask the puzzles done before again as well ("Go through them again") |
| `data=sample` | use the small composed sample instead of the built files in `site/data/puzzles/` (the built files are used by default when present; without them the sample is used) |
| `theme`, `board`, `motion` | as on the other pages |

How a puzzle plays:

* Lichess puzzles begin with the opponent's move that created the position; it slides
  in by itself. After each correct move of yours the opponent's reply is played for
  you, until the line ends. Any move that checkmates also counts on the last move,
  as on Lichess.
* **Right and wrong are shown on the board** (`board/feedback.js`): the move's squares turn green with a tick, or red
  with a cross while the piece shakes. The puzzle's last move also gets sparks and a lit edge. The marks leave with
  the opponent's reply or when the wrong move goes back. A move shown by the page or played by the coach gets none.
* **Sounds** (`board/sound.js`, computed in `board/voices.js`; no audio files): moves, captures, castling, checks,
  right, wrong, solved, set finished. The speaker under the board and Settings turn them off (`gf-sound`).
* A wrong move is left on the board for a moment, then slides back, with a short,
  gentle word. After the second one the page points to the hint.
* **When it is over it can be analysed** (`free.js`, `../replay/lines.js`): Back and Forward (or the arrow keys) step
  through the puzzle's own moves from the first position on, both sides can be moved from any of them, and the bar and
  the engine's three best lines follow. This includes puzzles that end in mate.
* **Nothing comes twice** (`../practice/done.js`): a finished position is remembered in `gf-practised` (the newest 3,000),
  solved or shown. Positions from games are known by their placement, side to move and castling rights, so find the move
  and the puzzles share them, and the same position from two games is one; database puzzles are known by id. Done ones
  count in "5 of 12" but are not asked, until the player picks "Go through them again".
* **No answer before a try:** cards that lead to an exercise draw the position, or the move that was played, never the
  better move. The report's examples keep it behind "Show the answer".
* **Hint** rings the piece to move; pressed again it draws the move. **Show the move**
  plays it. Both end a clean run.
* **Streak:** puzzles solved with no wrong move, no hint and no shown move, in a row.
  A wrong move or a shown move resets it. It and the best streak are kept in
  `localStorage` (`gf-puzzle-streak`, `gf-puzzle-best`).
* **Rating-band label:** each Lichess puzzle shows its level (200-point band, for
  example "1400 to 1599") and whether it is near, above or below your band.
* States: no positions of yours for a gap (offers the Lichess puzzles), the end of a
  set, and data that could not be loaded (a hint to serve over http).
* Keyboard: the board plays with the keyboard (see the board documentation); buttons
  and the pickers are ordinary buttons, and focus moves to "Next puzzle" after a solve.
  Moves and fades follow the reduced-motion setting through the tokens.

## Building the real puzzle files

The database is `lichess_db_puzzle.csv.zst` from <https://database.lichess.org/#puzzles>
(CC0, a few hundred MB). It is not downloaded by anything in this repository. Download
it yourself, decompress it, and run the script on the CSV:

```sh
zstd -d lichess_db_puzzle.csv.zst
uv run python scripts/build_puzzles.py lichess_db_puzzle.csv --out site/data/puzzles
# or without the intermediate file:
zstdcat lichess_db_puzzle.csv.zst | uv run python scripts/build_puzzles.py - --out site/data/puzzles
```

It writes `puzzles-<gap>.json` for the six gaps into the folder and prints how many rows it left
out and why. Options: `--min-rating` (600), `--max-rating` (2800), `--band-width` (200),
`--per-band` (60), `--budget-bytes` (2000000; the script fails when the files are larger), `--min-popularity` (80), `--min-plays` (100). The page then uses the files by default. The same input always gives the same files.

`site/data/` is git-ignored (see #256), so commit rebuilt files with `git add -f`:

```sh
git add -f site/data/puzzles/*.json
```

### Which puzzles a gap gets

| Gap | Lichess themes |
|---|---|
| `hung_piece` | `hangingPiece`, `trappedPiece`, `capturingDefender` |
| `missed_tactic` | `fork`, `pin`, `skewer`, `discoveredAttack`, `doubleCheck`, `attraction` |
| `king_safety` | `mateIn1`, `mateIn2`, `kingsideAttack`, `queensideAttack`, `attackingF2F7` |
| `threw_away_win` | `promotion`, `defensiveMove`, `quietMove`; fallback `advantage`, `crushing` (converting a won position) |
| `opening_trouble` | `opening` |
| `time_trouble` | fallback only: `oneMove`, `short` (what you can still play with seconds left) |

A puzzle goes to the first gap in this table that shares a specific theme with it, so no
puzzle is in two files. Every real row also has an outcome theme (`advantage`, `crushing`,
`equality`) and a length theme (`oneMove`, `short`, `long`, `veryLong`); these only count as
a fallback when no specific theme matched: first `oneMove` or `short` (time trouble), then
`advantage` or `crushing` (threw away a win). Then: rating inside the range, at least the popularity and plays
minimums, and per gap and rating band the most popular first (then most played, then
the higher id). Every kept line is replayed with python-chess and dropped when illegal.
The mapping is a first choice, not tuned; it lives in `GAP_THEMES` at the top of the script.

## The sample data

`site/data/puzzles-sample.json` holds, for the design and the tests:

* `own`: the nine flagged positions of the report's sample data (hung piece, missed
  tactic, threw away a win), real output of the gap classifier;
* `lichess`: 25 puzzles in the database's format, composed for this repository (a few
  replay well-known miniature games), so every gap has some. They are not copies of
  database rows and their ratings are estimates. Mates are checked to be mate and every line
  to be legal by `tests/test_build_puzzles.py`.

The file carries a credit line (format, themes and rating scale follow the CC0 Lichess
puzzle database) and the page says in one small line that it is sample data. The git
ignore rule for `data/` means the file was added with `git add -f`.

## Checks

```sh
uv run pytest -q tests/test_build_puzzles.py
node --test site/js/puzzles/test/solver.test.mjs site/js/puzzles/test/data.test.mjs
NODE_PATH="$(npm root -g)" node --test site/js/puzzles/test/puzzles.test.mjs   # needs Playwright
NODE_PATH="$(npm root -g)" node site/js/puzzles/test/shots.mjs                  # site/puzzles-shots/
```

## Not done here

Wiring into other pages and the shared header, the new piece set (CB-24), real
rating-band data, and using the engine to accept other good moves in own-mistake puzzles.


## Your level (#240)

* **Band:** from your rating (`report.player.rating` in the stored results; else the
  average of your own side's `WhiteElo`/`BlackElo` in the stored game headers; else
  1450) up 300. The target starts at the bottom, goes up 50 after a puzzle solved
  clean and down 50 after two misses in a row (a wrong move, a hint or a shown move
  is a miss), staying inside the band. Lichess puzzles only; the rest of the set is
  chosen again for the new target after each puzzle. `band.js`.
* **Easier / Harder** moves the whole band by 100 (at most 800 either way). It is
  shown for Lichess puzzles only: positions from your own games are ranked by how hard
  they are, which the control does not change. The nudge and the climb are kept in `localStorage` (`gf-puzzle-nudge`, `gf-puzzle-climb`).
* **Floor:** no puzzle more than 400 below the band's bottom is shown; an easier nudge
  lowers the band and so the floor with it. A visitor with no rating gets no floor (the
  default band is only a guess). The count next to each gap is the number in range. With no built files the small sample may
  have nothing in range, and the page says so.
* **Your games:** ranked and labelled by `rank.js` from what was checked: length of
  how soon the engine's line pays off (the first ply at which the mover is ahead in
  material or mates; never within the line counts as hardest), whether its move is a
  capture or check, and the size of the swing. "Quick check" or "Harder"; quick checks first up to 1600, harder first above.

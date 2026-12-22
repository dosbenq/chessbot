# Stockfish for the website's analysis

Issue #285. The site's analysis runs on **Stockfish**, in the visitor's browser. Our own engine,
the arena and the Lichess bot are untouched, and so are the fair-play rules for them in
`AGENTS.md`; the Play page still has our bot as its opponent (`site/js/play/engine.js`).

Why: a weak engine misses what matters, so "what should I play here?" came back with a very
ordinary move. The product owner asked for Stockfish.

## What ships

The official [`stockfish`](https://www.npmjs.com/package/stockfish) npm package
(nmrugg/stockfish.js, GPL-3.0), version **19.0.2**, the **lite, single-threaded** WebAssembly
build: about 1.8 MB of wasm plus 28 KB of loader, no `SharedArrayBuffer`, so no
COOP/COEP headers are needed and it works on any static host.

Nothing binary is committed. `scripts/fetch_stockfish.sh` downloads the package tarball from the
npm registry, **refuses it unless its SHA-512 matches the value pinned in the script**, and copies
three files into `site/engine-sf/` (git-ignored by that folder's own `.gitignore`):

| File | What |
|---|---|
| `stockfish.js` | the worker script (`stockfish-19-lite-single.js` from the package) |
| `stockfish.wasm` | the engine; the loader finds it by the script's name |
| `Copying.txt` | the GPL-3.0 text, served next to the engine and linked from the credit line |

```sh
sh scripts/fetch_stockfish.sh          # local development; skips the download if it is already there
```

`scripts/vercel_build.sh` runs it first on every deploy (`site/engine-sf` is copied to `_site`
with the rest of `site/`), so a checksum mismatch fails the deploy before the long build.

To update: change `VERSION` and `SHA512` (npm's `dist.integrity`, in hex) in the script, run it,
and run the tests. The npm tarball is about 160 MB because it holds all five builds; the download
takes a few seconds and only three files are kept.

If the files are missing, every page that uses the engine says so and names the command: the
import page ("The analysis engine is not here"), the analysis board (a notice with the command)
and the replay page (it falls back to the recorded answers).

## The engine module

`site/js/engine/stockfish.js` is `StockfishEngine`, the same promise API the site used for our
own engine (`ChessbotEngine`), so `analyse({fen, nodes})` callers did not change:

```js
import { startStockfish } from './js/engine/stockfish.js';
const engine = await startStockfish();                       // or new StockfishEngine(); await engine.ready
const r = await engine.analyse({ fen, nodes: 12000 });       // or { depth: 12 }, or both
const top3 = await engine.analyse({ fen, depth: 10, multipv: 3 });
```

`r` is `{bestmove, score, mate, depth, nodes, pv, lines, engine, engineBestmove}`. `score` is centipawns and `mate`
moves to mate (negative: the side to move is mated; 0: it is mated now), both **from the side to
move**, exactly one of them `null`. `lines` holds the best `multipv` lines, best first, each
`{multipv, score, mate, depth, nodes, pv}`; the top-level fields are those of the first. All lines come from
one finished iteration (the deepest depth at which every line has an exact score), so they have one depth,
distinct first moves and non-increasing scores even when a node limit stopped the search mid-iteration, and
`bestmove` is always `lines[0].pv[0]`. `engineBestmove` is Stockfish's own `bestmove` line, which a node limit
can take from the unfinished iteration. `nodes` is the search's count at its last report, so it can be a little
under the limit.
`moves: [...]` plays UCI moves from the FEN first; `signal` (an `AbortSignal`) stops a search.

* **Limits are depth or nodes, never time.** A request without either is rejected. The search
  never reads a clock.
* **Deterministic.** Every request starts with `ucinewgame` (which clears the hash table) and the
  engine is single-threaded, so the same position and limits give the same answer whatever was
  searched before and on whichever machine. `site/js/engine/test/stockfish.test.mjs` searches
  the same position twice with another position in between, and in a second engine process.
* **One search at a time per worker.** Requests queue; the import page runs one worker per
  spare core (at most four), as before.
* **Known answers are not searched again** (`memory.js`, #385). `startStockfish()` gives every engine
  of a page the same memory of finished iterations. A search to depth 18 is the first 18 iterations of
  one to depth 22, so a request for a depth is answered from them exactly as a fresh search would
  (`memory.test.mjs` compares the two with the real engine). A search that a node limit ends stops
  inside an iteration, so its answer serves the same node limit only. Searches of 60,000 nodes or more
  are also kept in the browser (IndexedDB `gapfinder.engine`, the newest 1,200 positions: only
  positions and engine lines), so the next page and the next visit have them. `{ memory: null }`
  switches it off, which the Play page's weakened opponent does.
* Stockfish's normalised centipawns are not our old engine's: the gap finder's thresholds and its
  400-point logistic are unchanged and still decide what the report flags.

## Where a person waits

`site/js/engine/pool.js` puts two or three workers behind one `analyse()`. Searches with
`priority: 'low'` are made ahead of the player: they never take the last free worker, and one is
stopped (and run again later) when every worker is busy and somebody waits. `priority: 'first'` is for the
position on the board where the coach also speaks about the last move: it goes before the rest, so the numbers
keep up when moves are played quickly, and the coach drops its searches of positions the player has left. Which worker runs a
search never changes its answer.

* **Find the move** lets the player move at once; the depth 18 search of the position runs while they
  think, and the verdict, the hints and the coach wait for it. A try that is 0.15 of the expected score
  below the best at two depths in a row from 12 on is marked wrong right away (three times the 0.05
  that is accepted); its numbers follow when the grade is finished.
* **A first answer everywhere** (#416): a position's score and lines are shown from depth 8 on, and a move the
  player tries gets its mark from a depth 12 look (`createLook` in `grade.js`) in a fraction of a second. The grading
  search goes on and corrects both in place. Only the depth 18 to 22 grade is ever kept or counted.
* **Game review**: the position on the board and the marks of tried moves share one pool, and the board's position
  goes first. The marks used to queue one behind another on a single worker and appear only at depth 18.
* **Analysis board**: one search of the position to 8 million nodes, shown from depth 8 on as it
  deepens. The threat and the "why" run beside it on the other workers.
* **Puzzles**: while solving, one search of a million nodes for the bar, shown from depth 8 on; after it, the
  same search as the find-the-move explorer (three lines, depth 18 deepening to 22). The coach has the
  other worker.
* **Play**: the opponent has a worker of its own, so its reply never waits for the coach or a score.
* Lines under depth 18 can be played from like any other. The depth is written beside them, and a first line that a
  deeper search drops is replaced in place.

`site/js/engine/score.js` holds the pure scoring helpers for the review and find-the-move pages:
`winPercent` (Lichess's curve, centipawns clamped to +-1000, a mate is worth +-1000 centipawns: 97.54 or 2.46, as in Lichess), `expectedPoints`,
`expectedPointsLoss`, `classifyMove` / `classifyLoss` (best, excellent <= 0.02, good <= 0.05,
inaccuracy <= 0.10, mistake <= 0.20, blunder), `moveAccuracy`, `gameAccuracy` (Lichess's formulas: no drop is 100, the +1 uncertainty bonus, window floor(plies / 10), harmonic mean with `1 / max(1, v)`; golden tests; volatility
weighted, or the plain mean), and the inputs the review needs for book, great, brilliant and
miss: `secondBestGap` (from a multipv result) and `materialBalance` (from a FEN).

`site/js/engine/credit.js` adds the one-line GPL credit to the page footer when the engine starts. It
names the exact version ("Stockfish 19", "stockfish.js 19.0.2") and links the licence text and the
source of that build by release tag: `nmrugg/stockfish.js` tag `v19.0.2` (its `src/` folder holds the
Stockfish C++ source and `build.js` that produced the files we serve) and `official-stockfish/Stockfish`
tag `sf_19`. When `VERSION` in `scripts/fetch_stockfish.sh` changes, change the versions in `credit.js`
too (its test pins them). This is the written offer of source GPL-3 section 6(d) asks for.

## Limits and timing

The import's depth presets keep one node budget for every preset, now **12,000 nodes per
position** (`NODES_PER_POSITION` in `site/js/app/depth.js`), a Stockfish search that
usually finishes depth 9 to 11 (the review measured it): Stockfish spends more time per node than our engine, so the old 20,000 would have made
an import about 50% slower. Lines for the report now come from Stockfish's own principal
variation (cut to the first move and three replies, as before) instead of extra searches.

Measured in headless Chromium on a 4-core machine (3 engine workers), 50 stubbed chess.com games
(the 12 fixture games repeated), "Standard" preset, `site/js/app/test/time-import.mjs`:

| Engine | Nodes per position | 50 games |
|---|---:|---:|
| Our engine (before #285) | 20,000 | 25 s |
| Stockfish lite | 20,000 | 39 s |
| Stockfish lite (shipped) | 12,000 | 28 s |

(Two runs each of ours and the shipped setting on an otherwise idle machine: 25.1 and 25.8 s,
27.8 and 28.4 s. Wall time moves a lot when the machine is busy: the first pair of runs, made
while other builds ran, gave 54 s and 49 s.) The depth cards' estimate ("about 0.6 s a game") comes from the page's own
calibration search and is, as before, optimistic; it measured 0.6 s here against 0.56 s a game
in the run.

```sh
NODE_PATH="$(npm root -g)" node site/js/app/test/time-import.mjs --games 50 --preset standard
```

## Licence

Stockfish is GPL-3.0. The site credits it in the footer (or, on the analysis board, in the
engine card) with links to the project, to the stockfish.js and Stockfish source tags of the served version and to `engine-sf/Copying.txt`. The
website's own code is separate from the engine binary, which is loaded as a worker.

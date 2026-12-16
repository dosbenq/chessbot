# The gap analysis in JavaScript

Issue #207 (story CB-15). The site has no server, so the gap finder of
[`gaps.md`](gaps.md) runs in the visitor's browser: `chessbot/gaps/analyse.py` and
`chessbot/gaps/classify.py` are ported to ES modules in `site/js/gaps/`, with the engine they
ask being the WebAssembly core ([`wasm.md`](wasm.md)). The Python stays the reference; the JS is
its twin, and a test proves they agree.

## Use

```js
import { analyseGames } from './js/gaps/index.js';

const engine = new ChessbotEngine();            // core/wasm/engine-worker.js
const report = await analyseGames({
  games,                                        // PGN strings, or objects with a `pgn` string
  username: 'some_player',
  engine,                                       // any object with analyse({fen, nodes}) -> {bestmove, score, mate}
  nodes: 60000,                                 // per position; node limits only, nothing reads a clock
  onGame: ({ done, total }) => {},              // optional progress
  signal,                                       // optional AbortSignal
});
```

`report` is `{username, engine, nodes, games, positions}`:

* `games`: one entry per game the player was in: `{index, headers, color, result, engine, moves,
  gaps, scores}`. `moves` is `MoveRecord.public()` for each of the player's moves; `gaps` is
  `{record, gap}` for each flagged move, `gap` being `Gap.public()` (`label`, `reason`, `also`,
  `facts`); `scores` repeats the expected scores and the drop unrounded.
* `positions`: every flagged move in the shape of `site/js/report/sample.js`:
  `{game: {index}, previous, record, gap}`, `previous` being the UCI of the move before it.
  Wiring this to the report page is a later issue.

## How the port maps to the Python

| JavaScript (`site/js/gaps/`) | Python | Notes |
|---|---|---|
| `analyse.js` `expected`, `expectedFor`, `endgameGuard`, `severity`, `initialSeconds`, `playerColor`, `playerResult`, `analyseGame`, `spellLine` | `chessbot/gaps/analyse.py`, `spell_line` and `game_over_evaluation` of `chessbot/web2/analysis.py` | Same constants, same arithmetic, same order of engine calls. `analyseGame` is `async`. |
| `analyse.js` `EngineAnalyzer` | `CoreAnalyzer.evaluate` / `next_move` | Turns the promise API's side-to-move score into white's point of view, like `CoreAnalyzer`. |
| `classify.js` | `chessbot/gaps/classify.py` | Rule for rule, in the same order, with the same sentences. |
| `facts.js` | the parts of `chessbot/web2/explain.py` the classifier calls: `exchange_gain`, `threats`, `motif_after`, `Line`, `_played_facts`, `_better_facts`, `_quiet_facts` | Facts only (see below). |
| `board.js` | the `chess.Board` methods those use | A `Position` that never changes; legality and notation from the vendored chess.js, everything else (attacks, null moves, the FEN) is arithmetic. Squares are python-chess's (a1 = 0). |
| `pgn.js` | `chess.pgn.read_game` | Headers (with the seven tag roster's defaults), main line, `[%clk]`. |
| `format.js` | `f"{x:.2f}"`, `round(x, 4)` | Python rounds an exact half to the even digit, JavaScript's `toFixed` up. |
| `index.js` | `scripts/gaps_report.py` (the loop) | New: the entry point. |

Functions keep the Python names in camelCase, and each has a comment saying which Python it is.
JSON keys stay snake_case, as in the Python, so the two outputs are the same.

Differences on purpose:

* `explain_move` also writes the sentences of a review; only its facts are ported (the wording
  never feeds the classifier). The Python catches an exception from the whole of `explain_move`
  and then has no facts; the JS catches an exception from the facts only.
* Praise (`_better_facts(praise=True)`) is not ported: the classifier never asks for it.
* `Board.is_game_over()` is the Python's without repetition (the gap finder's boards keep no move
  stack). Lines are checked with chess.js, so a line that is legal there is legal in Python.
* Names are compared with `toLowerCase`, Python's `casefold` also folds a few letters
  (the German sharp s is handled, the rest are not).
* PGN: variations, NAGs and `;` comments are skipped; a move is read leniently (check signs and
  `=` ignored), and reading stops at the first illegal move, as python-chess does.
* One tie-break is copied by hand: `_exchange_on` takes with the cheapest piece and, among
  equals, the first in python-chess's move order (pieces from the highest square down, then
  pawns, queen promotion first). `facts.js` says so where it happens.

## The parity test

`tests/gaps/test_js_parity.py` has no engine on either side. It scripts:

* **games** (7 PGNs, each read for 8 usernames): a table of engine answers per position and node
  limit, covering a mate against the player, a full principal variation, a spelt line, the
  engine's own move with a large drop (never flagged), castling, en passant, a promotion, the
  endgame guard (a drop of 0.2 unflagged, 0.35 a mistake), a stalemate thrown away, clocks and
  `TimeControl`, a game from a FEN, a finished game, black as the player and a game without the
  player. Python's `analyse_game` and `classify_game` and JS's `analyseGames` answer from the same
  table; the JS fails on any question the table lacks, and the test fails if the JS asked fewer.
* **classify**: 41 hand-made move records (positions and engine lines written in SAN) for the six
  gaps and `other`, plus 60 seeded random records that exercise every board fact on odd positions.
* **primitives**: 53 positions (hand-picked and seeded random games): FEN, legality verdicts,
  every legal move's notation, capture, en passant, castling, exchange gain and motifs, `threats`,
  `settled` and `shelter`.

Flags, labels, `also`, reasons, facts, lines and FENs must be equal; numbers agree to 1e-9.

The inputs and the Python's answers live in `site/js/gaps/test/fixtures/parity-cases.json`.
The pytest checks that file against the Python as it is today, then runs Node on it
(skipped, with a reason, when `node` is not installed). The Node tests compare the same file
without Python.

```sh
uv run pytest tests/gaps/test_js_parity.py -q
node --test site/js/gaps/test/*.test.mjs        # Node 22 does not take the folder itself
```

`engine.test.mjs` analyses one sample game with the real engine when `core/wasm/dist/` exists
(`sh scripts/build_wasm.sh`) and is skipped otherwise.

## Keeping the two in step

When `analyse.py`, `classify.py` or the parts of `explain.py` named above change:

1. Make the same change in the JS function that mirrors it (the comments name the Python).
2. `uv run pytest tests/gaps/test_js_parity.py`. If the Python changed an answer, the first test
   says the fixture is stale; if the JS has not followed, the second fails with the first
   differences.
3. Regenerate the fixture with `PYTHONPATH=. uv run python tests/gaps/test_js_parity.py --write`
   and commit it with the change, then run the Node tests.
4. A new gap label, fact kind or rule needs a scripted record in `HANDMADE` (or a game) that shows
   it, so the parity test covers it.

If a change makes the JS and Python differ on purpose, say so in the table above.

## Limits

* The parity test ties the JS to the Python on the scripted cases above, not on every position
  in the world. A rule that the cases do not reach could differ; the seeded random records and
  positions are there to make that unlikely, and a difference found later is a bug in the port.
* Floating point: `Math.pow` and Python's `math.pow` can differ in the last bit, so a drop that
  sits exactly on 0.15, 0.30 or 0.45 could flag differently. The cases keep clear of the edges.
* Speed: chess.js generates moves with their notation, so a flagged move's checks take tens of
  milliseconds in Node. The engine's search dominates.

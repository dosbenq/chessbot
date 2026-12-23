# The fast search (`FastSearch`)

The core has two searches. The first (`core/search.cpp`) is the reference: every feature sits behind its own option, and
with all of them off it matches the Python engine node for node. The second (`core/fast_search.cpp`) was written from
scratch for playing strength. `setoption name FastSearch value true` selects it. The two share the rules, the
evaluators and the UCI front end, and nothing else.

Nothing in it is new to computer chess. The techniques are the ones that strong open-source engines have converged on; the code,
and the numbers, are this repository's own.

## Files

| File | What it holds |
|---|---|
| `core/fast_position.hpp`, `.cpp` | the position: bitboards, a piece per square, hash keys, pins, checks, attacked squares, the move generator, static exchange |
| `core/fast_search.hpp` | the interface and the list of every number the search uses |
| `core/fast_search.cpp` | the table, the learned histories, move ordering, the capture search, the main search, iterative deepening, threads |
| `core/huge_pages.hpp` | asks Linux for 2 MB pages for the tables of both searches |
| `core/tools/fast_check.cpp` | compares the position code with the engine's `Board`, move by move |
| `core/tools/duel.cpp` | quick games between two settings, and the tuner (SPSA) |
| `tests/test_core_fast.py` | the tests |

## Why it is fast

* **Positions are copied, not undone.** About 220 bytes per move. Keys, the piece table and the checkers are updated move by move.
* **Only legal moves are generated.** `prepare()` computes the pins and every square the enemy attacks once per node. The
  same attack map then serves king moves, castling, move ordering and the history tables.
* **Moves are made only when they are needed.** The table move is tried before anything is generated, then captures, then
  quiet moves; the quiet moves of a node that cuts off early are never generated.
* **"Does this give check?" and "does this lose material?" are answered without making the move.**
* **The table remembers static evaluations**, so a position met again costs no network evaluation. Its entry is fetched
  into the cache while the move is still being made.

## How it decides what to look at

* **Table**: clusters of three 10-byte entries. An entry may be wrong (16 bits of the key are compared), so a table move is
  checked for legality before it is played.
* **Move ordering** learns from every cut-off: by from and to square and whether the piece leaves or enters danger, by the
  piece and the one, two, four and six moves before it, by pawn structure, and for captures by the piece captured.
* **Evaluation correction**: the search remembers how far the static evaluation was from the search result in positions
  with the same pawns, the same minor pieces, the same pieces of each colour or the same last two moves, and corrects for it.
* **Pruning** at low depth: razoring, reverse futility, null move (with a check for zugzwang at high depth), probcut, late
  moves, futility, bad history, and losing exchanges.
* **Reductions** grow with depth and move number and depend on the node type, the history, the correction and more. A reduced move that does
  better than expected is searched again, deeper if it does much better.
* **Extensions**: a table move that is much better than every other move is searched up to three plies deeper; if several
  moves beat beta the node ends at once.
* **Repetitions**: a side that can go back to an earlier position with its next move has at least a draw.

## Rules it keeps

* With one thread, no clock and an empty memory, the same position and limits give the same move, score and node count
  on every machine. `KeepHash`, `ClockSearch` and `Threads` above 1 are Lichess mode, as for the first search (`AGENTS.md`).
* It never opens a file, and reads the clock only under `ClockSearch`.
* `go nodes N` stops at exactly N nodes; a node is a move made, as in the first search. Depth 1 always completes, so a limit
  of a few dozen nodes can be passed.
* It needs a board that a game could reach. For any other board (a king missing, the side that has just moved in check, more
  pieces than promotions allow) the core uses the first search.

## How strong it is

Measured with the repository's own test (`scripts/run_test.py`, the large opening set) under the rules of `AGENTS.md`: 20,000
nodes a move for both sides, one thread, no clock, nothing kept between moves, and the shipped network `eval_net` in the
integer format, so anyone can repeat it. The seeds were written in pull request 423 before the runs. The opponent is the
first search with the Lichess bot's options and its three search upgrades.

| Run | Games | Won, drawn, lost | Elo over the first search |
|---|---|---|---|
| sequential test, `--elo0 0 --elo1 10 --max-pairs 2000 --seed 4230101` | 22 | 15, 6, 1 | verdict "gain" |
| fresh openings, `--fixed-pairs 200 --seed 4230102 --exclude-log sequential.jsonl` | 400 | 308, 59, 33 | +293 [+255, +331] |

The numbers compare two versions of this engine with each other. They are not ratings, and the lead over other engines is
likely to be smaller. The commands:

```bash
uv run python scripts/export_net_for_core.py eval_net_int.bin --format int
A='uci:core/chessbot-core@EvalFile=eval_net_int.bin@FastSearch=true@EndgameScale=true@Hash=64'
B='uci:core/chessbot-core@EvalFile=eval_net_int.bin@Selective=true@QsSee=true@Rfp=true@Futility=true@CheckExt=true@LmrLog=true@NullDynamic=true@Hash=64@Pvs=true@SeeOrder=true@EndgameScale=true@PartialRoot=true@Aspiration=true@Iir=true'
uv run python scripts/run_test.py --a "$A" --b "$B" --nodes 20000 --elo0 0 --elo1 10 --max-pairs 2000 --seed 4230101 --workers 2 --log sequential.jsonl
uv run python scripts/run_test.py --a "$A" --b "$B" --nodes 20000 --fixed-pairs 200 --seed 4230102 --exclude-log sequential.jsonl --workers 2 --log fixed.jsonl
```

## The games that steered the work

Quick games from `core/tools/duel.cpp`, one thread unless the row says otherwise, each opening played with both colours.
Both sides keep their memory between moves, and many rows use time instead of nodes. So these are not Elo measurements
(`AGENTS.md`), and none of them can justify a new default. The table gives the share of the points that the first named
side scored, with its 95% interval.

| What | Network | Nodes or time a move | Games | Score and 95% interval |
|---|---|---|---|---|
| first version against the first search (bot settings and `DeepPrune`) | 256 neurons | 10,000 | not noted | 79.0% [74.6, 83.4] |
| first tuning (6,000 pairs of games) against the version before | 256 neurons | 10,000 | 1,600 | 61.3% [59.4, 63.3] |
| second tuning, with eleven new numbers, against the first | 256 neurons | 10,000 | 1,600 | 56.0% [54.0, 57.8] |
| the same | 256 neurons | 60,000 | 500 | 54.2% [51.3, 57.1] |
| the evaluator's unit (scores divided by about 1.9) against none | kb2, 1,024 neurons | 10,000 | 300 | 67.1% [63.2, 71.2] |
| first tuning and unit against the first search (bot settings) | kb2, 1,024 neurons | 10,000 | 300 | 79.4% [75.7, 83.0] |
| second tuning against the first | kb2, 1,024 neurons | 10,000 | 500 | 57.1% [54.0, 60.5] |
| third tuning, with this network and at equal time, against the second | kb2, 1,024 neurons | 8 ms a move | 1,200 | 60.5% [58.4, 62.5] |
| third tuning against the first search (bot settings and `KeepHash`), at equal time | kb2, 1,024 neurons | 10 ms a move | 400 | 84.9% [82.2, 87.6] |
| the same, repeated by the pull request's reviewer on another machine | kb2, 1,024 neurons | 10 ms a move | 400 | 81.1% [77.8, 84.4] |
| the author's match with ten times the time | kb2, 1,024 neurons | 100 ms a move | 160 | 83.8% [79.7, 87.7] |
| the Lichess bot's setups against each other over UCI: four threads, 6 s and 0.1 s a move on the clock | kb2, 1,024 neurons | game clock | 12 | 10 wins, 1 draw, 1 loss, none on time |
| four threads against one | 256 neurons | 30 ms a move | 90 | 76.7% [70.5, 82.9] |

A fourth tuning, 3,500 pairs with a game clock of 1 s and 10 ms a move that also moved the numbers for the use of time,
showed no measurable change against the third (1,000 games, 50.5% [48.7, 52.3]), so the third stays.

Parts tried and left out, because 1,000 games showed no gain: null move in all-nodes (47.7% [45.4, 50.1]), a probcut depth that
falls with the margin (50.1% [47.8, 52.4]), less depth when the table entry is shallow (49.1% [46.7, 51.6]), a cutoff by a
shallower table score far above beta (50.1% [47.8, 52.3]).

## Changing it

Every number is in `CORE_FAST_PARAMS` with a range. The current values were tuned with a kb2 network. An evaluator with
scores of another size states it in `Evaluator::unit()`; one that behaves differently deserves its own tuning. To try a value against the current one:

```bash
sh core/tools/build_duel.sh /tmp/duel
/tmp/duel --openings chessbot/arena/data/openings.txt --eval-file NET --games 1000 --nodes 10000 --a "rfp_margin=90"
```

`--tune 6000` moves all of them at once over 6,000 pairs of games. Tune at a fixed time (`--ms 8`) rather than a fixed
number of nodes: some values make a node cheaper, and only the clock sees that. The duel tool is for finding candidates quickly. A
change of a default still needs the arena's sequential test, as `AGENTS.md` says.

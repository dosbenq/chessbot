# chessbot

A chess engine built in stages, where every change is judged by one number:
**Elo, measured in matches.**

The project is also an experiment in running software like a product team with
AI agents. Humans write the issues and decide what ships. Agents solve the
issues and review each other's pull requests. See [AGENTS.md](AGENTS.md).

## Roadmap

| Milestone | Goal | How we know it worked |
|---|---|---|
| 1. Classical baseline | Alpha-beta search with a hand-written evaluation, plus an arena that measures Elo | A reproducible Elo ladder: random mover, greedy player, engine at several depths |
| 2. Learned evaluation | Train a neural network to evaluate positions and plug it into the search | The neural version beats the baseline by a margin whose 95% interval excludes zero |
| 3. Public rating | Calibrate against rated opponents and run as a Lichess bot | A public rating anyone can check |

## Results

First official ladder of the classical baseline engine (milestone 1). Run on 2026-12-12 with the engine at
commit `540198a`, the head of pull request #23, which already includes `main` at `633ada5`. #23 was measured
before being squash-merged, so its commit on `main` will have a different hash; the engine code must be
identical, and if #23 changes before it merges this ladder must be re-run.

`engine:depth=N` looks N half-moves ahead (plus captures); `greedy` looks one half-move ahead and takes the most
material; `random` plays a random legal move; a game is drawn if it reaches 300 half-moves.

Every pair played 100 games (50 opening lines, each played with both colours), 1,000 games in total, with fixed
search depths and no clock. There were zero illegal moves and zero exceptions. Games ended by checkmate 936,
threefold repetition 53, fifty-move rule 7, insufficient material 3, ply cap 1, stalemate 0.

**Ladder** (the depth-1 engine = 0; 95% intervals)

| Player | Rating | 95% interval | Win / draw / loss (400 games) |
|---|---|---|---|
| `engine:depth=3` | +701 | [+571, +830] | 382 / 10 / 8 |
| `engine:depth=2` | +342 | [+244, +439] | 288 / 22 / 90 |
| `engine:depth=1` | 0 | anchor | 205 / 18 / 177 |
| `greedy` | no finite rating | n/a | 61 / 39 / 300 |
| `random` | no finite rating | n/a | 0 / 39 / 361 |

`greedy` and `random` lost all 100 games to every engine depth, so they have no finite rating on this ladder.
What the data support, at 95%, is that each is more than 570 Elo below the depth-1 engine. The summary files print
-800 for them; that is a capped stand-in, not a measurement or a bound. They cannot be ranked against each other
from this table; their order comes from their own match below.

**Head to head** (Elo of the first player over the second; a sweep gives only a bound, and an interval end at ±800 is the display cap, not a measured limit)

| Match | W / D / L of first | Elo | 95% interval |
|---|---|---|---|
| `random` vs `greedy` | 0 / 39 / 61 | -246 | [-307, -196] |
| `greedy` vs `engine:depth=1` | 0 / 0 / 100 | < -570 | one-sided bound |
| `engine:depth=1` vs `engine:depth=2` | 3 / 15 / 82 | -372 | [-488, -297] |
| `engine:depth=2` vs `engine:depth=3` | 6 / 7 / 87 | -392 | [-542, -304] |
| `engine:depth=1` vs `engine:depth=3` | 2 / 3 / 95 | -576 | upper limit -450; lower end not measured |

The order random < greedy < depth 1 < depth 2 < depth 3 follows from the head-to-head results above: three intervals and two one-sided 95% bounds, none of which includes zero.

**Command**

```bash
uv run python scripts/run_ladder.py --players random greedy engine:depth=1 engine:depth=2 engine:depth=3 \
    --games-per-pair 100 --workers 3 --anchor engine:depth=1 --out results/baseline-ladder
```

The summary is in [`results/baseline-ladder/`](results/baseline-ladder/); the game records are not committed. The
result does not depend on the worker count.

**Read this carefully**

- Ratings are relative to this ladder only. They are not comparable with any human or engine rating list.
- The intervals treat the two colour-reversed games from one opening as independent, which can make them too
  narrow for deterministic players (tracked in #10 and #31).
- Bounds are bounds, not measured values.
- Weakness found: several games were drawn by the fifty-move rule with the deeper engine far ahead in material
  (tracked in #43).

### External calibration of the compiled core

This measurement asks which Stockfish 19 `UCI_Elo` setting gives the classic core about half the
points at fixed node limits. It is an estimate on that opponent's scale under these conditions.
It is neither a FIDE nor a Lichess rating. Different opponent families need separate measurements.

To repeat one level, install Stockfish 19 as `stockfish`, then run from the repository root:

```sh
sh core/build.sh
uv run python scripts/run_calibration.py --a 'uci:core/chessbot-core@nodes=20000' \
  --stockfish-elo 1600 --stockfish-nodes 100000 --games 200 --workers 6 --seed 0 --out level1600.json
```

The shortcut sets `UCI_LimitStrength=true`, `Threads=1` and `Hash=16`. The seed fixes the opening
order. Stockfish randomises its weaker play, so even identical commands can produce different games.
For a different engine, replace the two Stockfish flags with `--b 'uci:COMMAND@nodes=N'` and specify
the opponent's settings. Supply `--scale` and `--level` only with a known reference for that opponent.

The compiled classic engine at `da6ffdf` played 800 games with full-width search and no forfeits.
Each level used seed 0 and both colours per opening. Stockfish 19 searched 100,000 nodes per move.

| Core nodes | Stockfish setting | Wins / draws / losses | Score (paired 95% interval) |
|---:|---:|---:|---:|
| 5,000 | 1400 | 77 / 1 / 22 | 77.5% (69.1–85.9%) |
| 5,000 | 1600 | 71 / 7 / 122 | 37.3% (30.3–44.2%) |
| 5,000 | 1900 | 16 / 5 / 79 | 18.5% (11.1–25.9%) |
| 20,000 | 1400 | 91 / 0 / 9 | 91.0% (85.5–96.5%) |
| 20,000 | 1600 | 111 / 4 / 85 | 56.5% (49.6–63.4%) |
| 20,000 | 1900 | 22 / 11 / 67 | 27.5% (19.6–35.4%) |

At 5,000 nodes the score crosses 50% between 1400 and 1600, at an estimated **1537**
(95% interval 1510–1567). At 20,000 nodes it crosses between 1600 and 1900, at **1667**
(1601–1714). The 91% score is outside the preferred range and serves only as a boundary
check. The score at 1600 and 20,000 nodes is still consistent with an even match.

The [level summaries](results/calibration/) interpolate between neighbouring scores. The
intervals use 2,000 weighted bootstrap samples, keeping each opening and both colours together
across levels. They describe sampling uncertainty. Changing the opponent, time control or
search settings can also shift the scale.

### Selective search against Stash

The recommended classic + selective build from `2f42415` played Stash 14.0 on 50 paired
openings with seed 0. It scored **40 wins, 23 draws and 37 losses** (51.5%, paired 95%
interval 42.2–60.9%). The result is consistent with an even match. We used 20,000 nodes
for the core and 27,648 for Stash. Both engines were single-threaded.

Stash 14.0 is listed at 2057 on [CCRL Blitz](https://www.computerchess.org.uk/ccrl/404/rating_list_all.html)
in the [reference supplied for this run](https://github.com/dosbenq/chessbot/issues/6#issuecomment-7665358184).
The node limits approximate equal time on the test machine. They do not reproduce the list's
time control. Stockfish's limited-strength settings also use Stash as an anchor, so the two
measurements are related. Comparing the numbers directly would also mix search configurations.

The [speed measurements](results/calibration/selective-throughput.json) used eight interleaved
rounds of eight positions. Median throughput for Stash 14 relative to the core was 1.396
(range 0.860–1.440) under load averages of 27.94–29.33 on 10 logical CPUs. The opponent's
budget is the closest multiple of 1,024 to 20,000 times the median ratio, accounting for how
often this version checks its node limit. The spread limits the precision of the time match.

## Running it

```bash
uv sync
uv run pytest -q
```

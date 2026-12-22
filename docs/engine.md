# The chess engine

This repository also holds a chess engine of our own, built in stages, where every change is judged by one
number: **Elo, measured in matches**. It is separate from the analysis on the Gapfinder site, which runs on
Stockfish. This page was the repository's README until the site became the front page; the measurements below
are unchanged.

* The compiled engine: [`core/`](../core/README.md), and its [UCI options](../core/docs/uci.md).
* The Python reference and the match arena: `chessbot/engine/`, `chessbot/arena/`.
* Running it as a Lichess bot: [lichess.md](lichess.md). Playing it locally: [web2.md](web2.md).
* All measurement records: [`results/`](../results/).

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

The summary is in [`results/baseline-ladder/`](../results/baseline-ladder/); the game records are not committed. The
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

A single-level Elo conversion drifts with the opponent setting. At 20,000 nodes,
1600 implies about 1645, while 1900 implies 1732. Their intervals overlap. The usual
400-point Elo curve need not match Stockfish’s random weakening at a fixed node budget,
so we use the local 50% crossing instead of averaging the conversions.

The [level summaries](../results/calibration/) interpolate between neighbouring scores. The
intervals use 2,000 weighted bootstrap samples, keeping each opening and both colours together
across levels. They describe sampling uncertainty. Changing the opponent, time control or
search settings can also shift the scale.

### Selective search with classic and integer evaluation

The compiled core at `d02d4a5` played the same openings with the classic evaluator and the
integer network exported from `eval_net.npz`. Both used `Selective=true` with other search
options at their defaults. Seed 0 fixes the openings, each played with both colours. The
classic engine searched **20,000 nodes** per move and the network **14,494 nodes**.
These budgets approximate equal thinking time on this machine.

The [timing run](../results/calibration/selective-int-throughput.json) interleaved ten rounds
of twelve openings at 150,000 nodes per engine (seed 613, load averages 3.39–3.87 on ten
logical CPUs). The median within-round speed ratio to classic was 0.725 for the network
(range 0.706–0.737) and 1.266 for Stash 14 (1.222–1.347). That puts the Stash target near
25,325 nodes. On five opening roots Stash returned 28,672 nodes for limits of both 25,600
and 27,648. The closer limit of 24,576 returned exactly 24,576 in all five checks.

| Opponent | Evaluator | Wins / draws / losses | Score (paired 95% interval) |
|---|---|---:|---:|
| Stash 14, 24,576 nodes | Classic | 48 / 16 / 36 | 56.00% (46.31–65.69%) |
| Stash 14, 24,576 nodes | Integer | 62 / 12 / 26 | 68.00% (60.13–75.87%) |
| Stockfish 19, setting 1900 | Classic | 60 / 11 / 129 | 32.75% (26.30–39.20%) |
| Stockfish 19, setting 1900 | Integer | 102 / 4 / 94 | 52.00% (45.55–58.45%) |

No games ended in forfeits. For each opening, subtract the classic score across its two games
from the integer score across its two games. Averaging these differences and using a two-sided
Student t interval gives the following estimates.

- Stash 14, 24,576 nodes — +12.00 percentage points (95% interval -0.28 to +24.28).
- Stockfish 19, setting 1900 — +19.25 percentage points (95% interval +10.68 to +27.82).

As a sensitivity check, the original 25,600-node Stash request gave classic 40/23/37
(51.5%) and integer 64/7/29 (67.5%). The paired difference was +16.0 percentage
points (95% interval +2.33 to +29.67). One interrupted integer run was discarded
before rerunning all 100 games. These are the same openings as the primary comparison,
so the two results cannot be counted as independent evidence.

The outer Stockfish levels add 100 games per configuration. Classic at setting 1600
scored 52/8/40 (56%, paired 95% interval 45.59–66.41%). Integer at 2100 scored
42/4/54 (44%, 33.40–54.60%). Neither match had forfeits. The observed 50% crossings
are near [1677 for classic](../results/calibration/selective-classic-n20000-summary.json)
and [1950 for integer](../results/calibration/selective-int-n14494-summary.json). Treat
these as exploratory. Across 2,000 paired bootstrap draws, classic's lower endpoint
fell outside the tested range (upper endpoint 1750), and neither endpoint was bounded
for integer. The comparison at the shared 1900 setting gives better evidence of a gain
than subtracting the two crossings.

Each interval treats one opening pair as one observation. The Stash and Stockfish settings are separate reference points and
share a calibration anchor. These results do not give a human rating.

To repeat the primary comparison, use the binaries listed in [issue #6](https://github.com/dosbenq/chessbot/issues/6#issuecomment-7665358184)
and run the following from the repository root.

```sh
sh core/build.sh
uv run python scripts/export_net_for_core.py int-eval.bin --weights chessbot/nn/weights/eval_net.npz --format int
uv run python scripts/run_calibration.py speed \
  'uci:core/chessbot-core@nodes=150000@Selective=true' \
  'uci:core/chessbot-core@nodes=150000@Selective=true@EvalFile=int-eval.bin' \
  'uci:stash-14@nodes=150000' --rounds 10 --positions 12 --seed 613 --out timing.json
for mode in classic int; do
  subject='uci:core/chessbot-core@nodes=20000@Selective=true'
  if [ "$mode" = int ]; then
    subject='uci:core/chessbot-core@nodes=14494@Selective=true@EvalFile=int-eval.bin'
  fi
  uv run python scripts/run_calibration.py --a "$subject" --seed 0 --games 100 --workers 4 \
    --b 'uci:stash-14@nodes=24576' --level 2057 --scale 'CCRL Blitz (Stash reference)' \
    --out "$mode-stash14-adjusted.json"
  uv run python scripts/run_calibration.py --a "$subject" --seed 0 --games 200 --workers 5 \
    --stockfish-elo 1900 --stockfish-nodes 100000 --out "$mode-sf1900.json"
done
uv run python scripts/run_calibration.py --a 'uci:core/chessbot-core@nodes=20000@Selective=true' \
  --seed 0 --games 100 --workers 4 --stockfish-elo 1600 --stockfish-nodes 100000 --out classic-sf1600.json
uv run python scripts/run_calibration.py --a 'uci:core/chessbot-core@nodes=14494@Selective=true@EvalFile=int-eval.bin' \
  --seed 0 --games 100 --workers 4 --stockfish-elo 2100 --stockfish-nodes 100000 --out int-sf2100.json
uv run python scripts/run_calibration.py summarize classic-sf1600.json classic-sf1900.json
uv run python scripts/run_calibration.py summarize int-sf1900.json int-sf2100.json
```

The calibration command checks that the compiled engine accepts the requested network before
timing or playing. The report stores its SHA-256. The summary command rejects mismatched network
digests even when two weight files have the same name.

### Search settings against external opponents

At `d2b930c` (core `32e6e90`), both configurations used the shipped `eval_net.npz`
in integer format, 14,494 nodes per move, `Selective` and `QsSee`. The recommended
configuration also enabled `Rfp`, `Futility` and `CheckExt`. Each cell covers the
same 50 seed-0 openings with colours reversed, 100 games and no forfeits.
This measures the combined effect at equal nodes. The time per move can differ.

| Opponent | Baseline W/D/L (score) | Recommended W/D/L (score) | Difference in percentage points [95% interval] |
|---|---:|---:|---:|
| Stash 14 at 24,576 nodes | [71/7/22](../results/calibration/transfer-baseline-stash14.json) (74.5%) | [82/7/11](../results/calibration/transfer-recommended-stash14.json) (85.5%) | +11.00 [+1.04, +20.96] |
| Stockfish 19 at setting 1900 and 100,000 nodes | [49/5/46](../results/calibration/transfer-baseline-sf1900.json) (51.5%) | [71/5/24](../results/calibration/transfer-recommended-sf1900.json) (73.5%) | +22.00 [+10.64, +33.36] |

For each opening, average the two game scores for each configuration and subtract
the baseline from the recommended score. The interval uses the mean of those 50
differences plus or minus 2.009575 times their sample standard error. Each opponent
has its own interval. The two matches reuse openings, and Stockfish randomises its
weakened play. These results do not establish a rating for a Leela-trained network.

To repeat, build the core and export `int-eval.bin` as above, then run

```sh
for mode in baseline recommended; do
  subject='uci:core/chessbot-core@nodes=14494@Selective=true@QsSee=true@EvalFile=int-eval.bin'
  if [ "$mode" = recommended ]; then
    subject="$subject@Rfp=true@Futility=true@CheckExt=true"
  fi
  uv run python scripts/run_calibration.py --a "$subject" --seed 0 --games 100 --workers 5 \
    --b 'uci:stash-14@nodes=24576' --level 2057 --scale 'CCRL Blitz (Stash reference)' \
    --out "transfer-$mode-stash14.json"
  uv run python scripts/run_calibration.py --a "$subject" --seed 0 --games 100 --workers 5 \
    --stockfish-elo 1900 --stockfish-nodes 100000 --out "transfer-$mode-sf1900.json"
done
```

### Earlier Stash comparison

The earlier classic build at `2f42415` scored 40/23/37 against Stash 14.0 over 50 opening
pairs (51.5%, 95% interval 42.2–60.9%). Its 27,648-node Stash limit was based on an
[earlier timing run](../results/calibration/selective-throughput.json) and overshot the target
on the five roots checked above. This comparison uses the same seed and openings and is
kept separate. Stash 14.0 was listed at 2057 in the [CCRL Blitz reference supplied for the
run](https://github.com/dosbenq/chessbot/issues/6#issuecomment-7665358184). A fixed node
budget does not reproduce that list's time control.

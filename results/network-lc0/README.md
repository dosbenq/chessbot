# Network trained on Leela data (issue #107)

Same network shape as `eval_net.npz` (768 inputs per view, 256 hidden, 1 output), trained on Leela Chess Zero's self-play rows,
measured in the compiled core against `eval_net.npz`. Files: `grid.json` (the grid, selection rule and seeds, declared before the
runs), `report.json` (every run: hyperparameters, seeds, both validation losses, per-epoch history, throughput, SHA-256 of the
weights, export check, short match; the confirmation and informational matches of the chosen run), `runs.md` (the table),
`integer_*` (the integer-format export checks for all six runs and `eval_net`), `converter_settings.json` (the settings of the
conversion that produced the Leela rows). No weights are committed.

## Data and licence

Leela Chess Zero's published training files (`test80` run 1, record version 6, converted by `scripts/build_lc0_data.py`, #83),
Open Database License, contents under the Database Contents License (see `chessbot/nn/weights/DATA_LICENCES.md`). **The Leela
data is ODbL and the product side has not decided how that applies to weights trained on it, so no weights file is committed**;
weights stay in the private data folder (`lc0_runs/<name>/weights.npz`, hashes in `report.json`). The Lichess rows (CC0) are as for
`eval_net.npz`. Leela rows are training data only, never read when the engine chooses a move.

The teacher's settings (the converter's flags: one position in 4 per game, the first 16 plies deduplicated per shard, captures and
promotions as best move, positions in check and Chess960 games dropped, 2,000 games per shard; the filter order and the target
formula) are in `converter_settings.json`.

The grid trained on a **snapshot of 41 of the 100 source files** (the converter had finished 41 when the snapshot was taken; the
list is in `grid.json`): 970 shards, 32,797,740 train rows, 1,815,391 validation rows. The download finished (all 100) only after the
grid, so a later retrain on the full set will not be directly comparable without noting this.

## Runs

Same code, seed 0, batch 16384, Adam lr 2e-3 with the `train_nn.py` schedule, K = 400, dense first layer, `mps`.

| run | data | lambda | train rows | epochs | hours | Leela val loss | Lichess val loss | short match W/D/L (pairs), Elo |
|---|---|---|---|---|---|---|---|---|
| control-lichess | Lichess | 1.0 | 15,868,453 | 80 | 0.61 | 0.01958 | 0.01149 | 128/44/128 (150), 0 |
| lc0-l100 | Leela | 1.0 | 32,797,740 | 20 | 0.30 | 0.01276 | 0.02222 | 176/19/105 (150), +84 |
| lc0-l070 | Leela | 0.7 | 32,797,740 | 20 | 0.32 | 0.01290 | 0.02164 | 183/16/101 (150), +97 |
| lc0-l050 | Leela | 0.5 | 32,797,740 | 20 | 0.31 | 0.01328 | 0.02164 | 170/26/104 (150), +78 |
| mixed-l100 | Leela + Lichess | 1.0 | 48,666,193 | 14 | 0.35 | 0.01364 | 0.01392 | 180/21/99 (150), +96 |
| mixed-l070 | Leela + Lichess | 0.7 | 48,666,193 | 14 | 0.51 | 0.01396 | 0.01398 | 184/16/78 (**139**), +140 |

Losses are mean squared error of `sigmoid(prediction/400)` against `sigmoid(search value/400)` (the quantity `eval_net.npz` was
scored on: its Lichess validation loss is 0.011551). The control, which is the recipe of `eval_net.npz` run through this code,
reaches 0.01149 on the Lichess validation set and plays level with `eval_net.npz` (0 Elo over 150 pairs). So the new code
reproduces the old result; differences below come from data and targets. The grid ran on a shared machine:
while the policy pilot's fixed-playout matches were still using the GPU and other solvers were using the CPU, so the hours (0.30 to
0.61, `mixed-l070` slowest at 0.51) are not clean timings. GPU-side step throughput, one resident batch, was 646k to 809k rows per
second (`throughput` in `report.json`).

Every loss is worse on the other source than on its own: Leela-only runs are far from Lichess (0.022 against 0.0115), the Lichess
control is far from Leela (0.0196 against 0.0128). The mixed runs sit near 0.014 on both. Blending in the game result (lambda 0.7
or 0.5) does not lower the search-value loss, as expected, since that loss is measured against the search value only.

## Short matches and the selection

Each exported network (checked bit for bit against `core_reference.py` on 2,000 positions) played `eval_net.npz` in the compiled
core: 20,000 nodes, `Selective=true`, `scripts/run_test.py` seed 20261213, up to 150 opening pairs, with test bounds (-0.5/+0.5 Elo,
alpha = beta = 1e-9) chosen so that the test would not stop early. **That did not hold:** the test can stop early with these
bounds, and one match did (below). Two facts to state plainly:

- **First-pass mistake.** The first pass used bounds of -1000/+1000 Elo, which let every match stop with "gain" after 24 to 30 pairs.
  That pass was discarded unused and every match replayed with elo0 -0.5, elo1 0.5 (the seed and pair count are unchanged; the
  amendment is in `grid.json`). The bounds were changed after the first-pass results were seen; in that pass `mixed-l070` was last of
  the five candidates (+85 over 27 pairs) and `mixed-l100` led, so the change worked against the first pass's leader.
- **One screening match is 139 pairs, not 150.** `mixed-l070` stopped at 139 pairs under the replayed bounds (the test reached its
  "gain" verdict). It was not replayed. A match that stops early stopped because it was running hot, so **that match's +139.5 Elo is
  optimistic for that reason** (this corrects the earlier statement that these bounds "cannot stop early"; the correction is also in
  `grid.json`). The choice would flip to `mixed-l100` if `mixed-l070` had scored 2 or fewer of the 22 missing game points.

Selection rule (declared before the runs): highest short-match Elo, candidates within 10 Elo of it tied, ties to the lowest sum of
the two validation losses. `mixed-l070` has the highest Elo (+139.5, score 0.6906 over 139 pairs), 40 Elo above the next, so
nothing was tied and it was chosen. **Worst-case check (arithmetic only, no games):** if the missing 11 pairs had all been lost
by `mixed-l070`, its score over 150 pairs would be 0.6906 x 139 / 150 = 0.640, about +100 Elo. It would still be first, but
`lc0-l070` (+97.4) and `mixed-l100` (+96.2) would then be within 10 Elo, and the tie-break (lowest validation-loss sum: 0.02756
for `mixed-l100`, 0.02794 for `mixed-l070`) would choose `mixed-l100`. So the choice of `mixed-l070` over `mixed-l100` depends on
that unplayed tail; the two are not separated by the short matches.

## Confirmation (gating)

`mixed-l070` (A) against `eval_net.npz` (B), both exported with `scripts/export_net_for_core.py`, compiled core, equal nodes, run
on commit `c1eb057` of this branch (the `main` merge before PR 130; the engine's output was unchanged by PR 130):

```
uv run python scripts/run_test.py --a 'uci:<core>@EvalFile=mixed-l070.bin@Selective=true' --b 'uci:<core>@EvalFile=eval_net.bin@Selective=true' --nodes 20000 --elo0 0.0 --elo1 20.0 --seed 20261214 --workers 2 --log <private log>
```

142 opening pairs (284 games), W/D/L 155/25/104, verdict **gain**, relative Elo (A minus B) **+63.1**, 95% confidence sequence
**[+0.9, +146.7]**, no forfeits (`results/network-lc0/report.json`, `confirmation`). The lower end is barely above zero; the
sequential test stopped at 142 pairs, so the interval is wide. Played once, no rerun. The short-match seed was a different one
(20261213) but the same 5,120-opening pool and `mixed-l070` was picked as the best of five on those matches, so a selection effect
is possible and the point estimate is probably optimistic.

## Informational matches (not gating), seed 20261215, sequential test 0/20 Elo, up to 500 pairs

| A | B | pairs | W/D/L | verdict | Elo (A minus B), 95% interval |
|---|---|---|---|---|---|
| `mixed-l070` float format | classic evaluation | 13 | 19/2/5 | gain | +209, [+9, +1293] |
| `mixed-l070` integer format | `eval_net` integer format | 42 | 55/4/25 | gain | +130, [+8, +1031] |

Both stopped early on "gain", so the intervals are very wide. Network v2 (`eval_net_v2.npz`) is not merged (PR 65); that comparison
was skipped. Integer-format export of every network (`export_net_for_core.py --format int`; the loader's refusal of overflowing weights was
not triggered for any): the core's sums and centipawns equal `CoreIntNetworkEvaluator` on 2,000 of 2,000 positions for all seven
(`integer_format_parity.json`). The rounding error is the integer network's value minus the float network's, rounded as the cores
return them, over 2,000 seeded positions (seed 20261213; `integer_quantisation.json`, which also has the unrounded figures and the
99th percentile):

| network | integer export | largest rounding error (cp) | mean rounding error (cp) |
|---|---|---|---|
| `eval_net` | ok | 28 | 5.7 |
| control-lichess | ok | 25 | 5.4 |
| lc0-l100 | ok | 31 | 7.4 |
| lc0-l070 | ok | **88** | 11.4 |
| lc0-l050 | ok | 52 | 9.3 |
| mixed-l100 | ok | 49 | 7.5 |
| mixed-l070 | ok | 46 | 7.8 |

`lc0-l070` has the largest error (88 cp at most, 11.4 on average). The reviewer's figures (a different 2,000 positions, seed 7)
differ by a few cp and agree in order.

## What we learn

On equal nodes, with the same shape, a network trained on Leela rows mixed with the Lichess rows and a 0.7 blend of search value
and game result plays stronger than `eval_net.npz` in the compiled engine, although its loss on the Lichess validation set is
about 20% higher (0.01398 against 0.01155): predicting Stockfish-scored Lichess positions and playing strength are not the same
thing. All five candidates scored well above even in the short matches (+78 to +140 Elo over 139 to 150 pairs); the Lichess
control, which differs only by data, scored 0. The data matters. The confirmation's lower bound is just above zero, the choice
among the top candidates is not settled by 150 pairs, and the Elo is relative to this repository's own ladder. Whether to publish
weights trained on the Leela data is the product side's decision (ODbL).

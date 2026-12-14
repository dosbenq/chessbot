# Network trained on Leela data, round 2 (issue #136)

Round 1 (#107, `results/network-lc0/`) trained the shipped network shape (768 inputs per view, 256 hidden, 1 output) on 41 of the
100 Leela files for 20 to 30 minutes. This round changes three things with the same shape and the same code path: **all 100 files**
(76.6 million Leela training rows against 32.8 million), **a longer schedule** (3 times the epochs), and **training for the integer
format** (a quantisation-aware fine-tune). Everything is measured in the compiled core in the **integer format with
`Selective=true QsSee=true`, 20,000 nodes for both sides**, against `mixed-l070` of #107 (unchanged).

Files: `grid.json` (the grid, seeds, selection rule and ship rule, committed and pushed before the first training run),
`report.json` (every run: hyperparameters, both validation losses, per-epoch history, throughput, SHA-256 of the weights, export
checks in both formats, rounding error, GPU context, and every match with its command), `runs.md` (the grid table). The Leela
conversion's settings are those of `results/network-lc0/converter_settings.json`, unchanged. **No weights file and no Leela rows
are committed or uploaded** (see the licence note).

## Grid

Same code, seed 0, batch size 16,384, Adam lr 2e-3 with the `train_nn.py` schedule (warm-up, cosine decay to 2% over all steps, so
the rate is decayed to the end), K = 400, dense first layer, `mps`. Data: all 100 source files (listed in `grid.json`): 2,267 shards,
**76,643,360 Leela training rows and 4,261,745 Leela validation rows**; Lichess rows as in #107: 15,868,453 training and 880,086
validation rows. In the mixed runs the **Leela share is 82.8%** of the training rows (round 1: 67.4%); `r2-lc0-l070-long` is 100%
Leela. Training commit `d4343a8` of this branch (the code of this pull request up to the grid; the driver was fixed afterwards,
see "Deviations and disclosures").

| run | data | blend (search share) | train rows | Leela share | epochs | steps | rows seen | hours | GPU rows/s (bench) | Leela val loss | Lichess val loss | integer export | rounding error max / mean (cp) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `r2-mixed-l070` | Leela + Lichess | 0.7 | 92,511,813 | 82.8% | 14 | 79,044 | 1.30 bn | 0.60 | 684,315 | 0.01249 | 0.01576 | ok | 44.7 / 7.50 |
| `r2-mixed-l070-long` | Leela + Lichess | 0.7 | 92,511,813 | 82.8% | 42 | 237,132 | 3.89 bn | 1.90 | 850,516 | 0.01215 | 0.01579 | ok | 47.6 / 6.50 |
| `r2-mixed-l100-long` | Leela + Lichess | 1.0 | 92,511,813 | 82.8% | 42 | 237,132 | 3.89 bn | 1.93 | 846,046 | 0.01198 | 0.01604 | ok | 46.4 / 7.01 |
| `r2-lc0-l070-long` | Leela only | 0.7 | 76,643,360 | 100% | 42 | 196,434 | 3.22 bn | 1.99 | 860,262 | 0.01195 | 0.02099 | **refused** | - |
| `r2-best-qat` | as `r2-mixed-l070-long` | 0.7 | 92,511,813 | 82.8% | 4.2 | 23,713 | 0.39 bn | 0.26 | not measured | 0.01222 | 0.01522 | ok | 0.0 / 0.00 |

* Both validation losses are the mean squared error of `sigmoid(prediction/400)` against `sigmoid(search value/400)` at the last
  epoch. **They are not comparable with round 1's column**: the Leela validation split now covers all 100 sources (4.26 million rows
  against 1.82 million) and the Lichess share of the training mix is smaller. `r2-best-qat`'s losses are those of its rounded weights.
* Rounding error: the integer network minus the float network over 2,000 seeded positions (seed 20261213), centipawns, largest and
  mean absolute difference before rounding to integers (the rounded figures, 45/7.50, 48/6.51 and 46/7.02, are in `report.json`). For
  reference `mixed-l070` of #107 had 46 / 7.8 on the rounded measure. **`r2-best-qat`'s 0.0 is true by construction**: its saved
  weights are the rounded values, so the integer file holds exactly the function that was trained. It is not evidence of strength.
* Export checks, both formats, 2,000 positions each: the exact format (`nnue_check eval`) equals `core_reference.CoreNetworkEvaluator`
  bit for bit (2,000 of 2,000, largest difference 0.0) for all five networks; the integer format (the integer driver of
  `tests/test_core_nnue_int.py`) equals `CoreIntNetworkEvaluator` in the sum and the centipawns (2,000 of 2,000) for the four that export.
* **GPU shared?** `r2-mixed-l070` ran while the policy pilot's matches (`run_pv_experiment.py`, about 59% CPU at the start) were
  using the machine; the other job had gone when it finished, so its 0.60 hours are not a clean timing. The three long runs ran with no
  other repository job above 5% CPU at start and end, except a small job (`train_kb_lc0.py`, 6 to 8% CPU) at the end of `r2-lc0-l070-long`
  and the start of `r2-best-qat`. Mean training throughput (rows per second, whole epochs): 623k, 596k, 594k, 484k, 427k. The bench
  figure is one resident batch on the GPU alone. CPU was shared with other solvers' matches throughout.
* **The Leela-only long run's integer export is refused**: an output weight of magnitude 9.24 does not fit the output scale 2^-12
  (largest 7.99976). By the declared rule a run whose integer export is refused is out. Its exact-format check passes. See
  "Deviations and disclosures" for the match that was played for it and issue 144.

## Screening (seed 1360301, `--fixed-pairs 300`, 300 pairs = 600 games each, the same 300 openings for every candidate)

A: the candidate, B: `mixed-l070` of #107, both in the integer format, 20,000 nodes. Command pattern:
`uv run python scripts/run_test.py --a 'uci:<core>@EvalFile=<candidate>_int.bin@Selective=true@QsSee=true' --b 'uci:<core>@EvalFile=mixed-l070_int.bin@Selective=true@QsSee=true' --seed 1360301 --nodes 20000 --fixed-pairs 300 --workers 2 --log screening.jsonl`

| candidate | games W/D/L | score | Elo (A minus B) | 95% interval |
|---|---|---|---|---|
| `r2-mixed-l070` | 296/83/221 | 0.5625 | +43.7 | [+4.9, +82.3] |
| `r2-mixed-l070-long` | 332/66/202 | 0.6083 | **+76.5** | [+25.9, +117.5] |
| `r2-mixed-l100-long` | 312/83/205 | 0.5892 | +62.6 | [+19.8, +99.8] |
| `r2-lc0-l070-long` | out (export refused); see below | | | |

No forfeits. The intervals are the arena's interval over opening pairs at 300 pairs.

**Selection** (rule fixed in `grid.json`: highest Elo, runs within 10 Elo tied, ties to the lowest validation-loss sum): the highest is
`r2-mixed-l070-long` (+76.5); the next, `r2-mixed-l100-long`, is 13.9 Elo lower, so nothing is tied and **`r2-mixed-l070-long` was
selected** (`selection.json` content is in `report.json`). The four intervals overlap widely: the screening does not separate the
long run from the short one (33 Elo apart, no direct match was played), nor 0.7 from 1.0 (14 Elo, intervals overlap). More data and more
epochs together are positive against `mixed-l070` of #107 at about +44 (short) and +77 (long); which of the two causes how much is not
separated by these matches.

## Quantisation-aware fine-tune (seed 1360302)

`r2-best-qat` is `r2-mixed-l070-long` fine-tuned for 4.2 epochs (10% of the long schedule) at lr 2e-4 (warm-up and cosine over its own
steps, fresh Adam state, seed 1, same data and blend), with `--qat`: first layer rounded to 2^-7 and clipped to the int16 range,
activations clipped to 0..1 (0..128 at 2^-7), output weights rounded to 2^-12 and the output bias to 2^-19, straight-through gradients,
first-layer values within +-64 (the exporter's limit), and each hidden unit's column projected back inside the loader's overflow
bound after every step (never needed: 0 columns were projected). The saved weights are the rounded values and the integer export
of the saved file was checked to be accepted at the end of the run. Against its parent, same options, `--fixed-pairs 300`:

`uv run python scripts/run_test.py --a 'uci:<core>@EvalFile=r2-best-qat_int.bin@Selective=true@QsSee=true' --b 'uci:<core>@EvalFile=r2-mixed-l070-long_int.bin@Selective=true@QsSee=true' --seed 1360302 --nodes 20000 --fixed-pairs 300 --workers 2 --log qat.jsonl`

256/94/250 games, score 0.505, **+3.5 Elo, 95% interval [-33.9, +40.9]**: no measurable change. By the declared rule (keep it only if
the interval is above zero) **the fine-tune is not kept and `r2-mixed-l070-long` stands.** The rounding error of 47.6 cp at most
(6.5 cp on average) that the integer export costs the parent is not, on these 300 pairs, a measurable Elo loss that the fine-tune
recovers. #117's 19 Elo at equal nodes for `eval_net` is below what 300 pairs can resolve (the interval is +-37), so this does not
refute it; it says the fine-tune did not show a gain.

## Confirmation (seed 1360303, sequential test `--elo0 0 --elo1 10`)

`uv run python scripts/run_test.py --a 'uci:<core>@EvalFile=r2-mixed-l070-long_int.bin@Selective=true@QsSee=true' --b 'uci:<core>@EvalFile=mixed-l070_int.bin@Selective=true@QsSee=true' --seed 1360303 --nodes 20000 --elo0 0.0 --elo1 10.0 --max-pairs 4541 --exclude-log screening.jsonl --exclude-log qat.jsonl --workers 2 --log confirmation.jsonl`

The openings of the screening and fine-tune matches (579) are excluded, so the confirmation plays fresh openings; `--max-pairs 4541`
is every opening left (run_test.py refuses its default 5,000). **65 pairs (130 games), 76/12/42, verdict gain, Elo +93.0, 95%
confidence sequence [+3.3, +745.3], no forfeits.** The test stopped at 65 pairs because it was running hot, so the point estimate
is optimistic and the interval is very wide; read it as "positive, lower end barely above zero". The screening's +76.5 [+25.9, +117.5]
for the same network (best of three valid candidates, so it too is probably optimistic) is the better size estimate. Played once.

Ship rule: the verdict is "gain", so **`r2-mixed-l070-long` becomes the recommended private network and the teacher candidate for
#119** (its weights file and SHA-256 below stay in the private data folder).

## Ladder record

| match | command differences | pairs | games W/D/L | Elo (A minus B) | 95% interval |
|---|---|---|---|---|---|
| final vs `eval_net` (integer format both, 20,000 nodes both), seed 1360304 | `--fixed-pairs 500` | 500 | 657/70/273 | **+140.6** | [+59.7, +170.1] |
| final vs classic evaluation at equal time, seed 1360305 | `--nodes-a 14936 --nodes-b 20000 --fixed-pairs 300` | 300 | 488/18/94 | **+273.4** | [+207.3, +323.7] |

A is the final network in both rows (`uci:<core>@EvalFile=r2-mixed-l070-long_int.bin@Selective=true@QsSee=true`); B is
`eval_net` exported with `--format int`, or the classic evaluation (`uci:<core>@Selective=true@QsSee=true`). Equal time: the
integer network's speed over the classic evaluation's, measured by interleaved UCI runs (12 rounds, 60 seeded positions, 300,000 nodes
each, order rotating, same options): median **0.7468** (rounds 0.549 to 0.769; median 3.33 against 4.44 million nodes per second;
1-minute load 2.4 to 2.9), so the network gets 20,000 x 0.7468 = 14,936 nodes and the classic evaluation 20,000 (`speed.json` content
in `report.json`). These Elo figures are relative to this repository's own ladder, not Lichess or FIDE ratings. Round 1's reviewer
measured `mixed-l070` at +106.8 [+44.6, +136.7] over `eval_net` in the same configuration (500 pairs); the figure here, +140.6, is for
the new network on a different opening order.

## Deviations and disclosures

1. **A match was played for a run whose integer export was refused.** The driver did not stop `r2-lc0-l070-long` before its screening
   match; `r2-lc0-l070-long_int.bin` did not exist, the engine (which leaves the previous evaluator in place when an `EvalFile` cannot be read, `core/docs/uci.md`) played its classic evaluation (checked afterwards: with an unreadable `EvalFile` the core's search output on a test position equals the one with no network and differs from the one with `mixed-l070`), and the match was 111/24/465 games
   (-235 Elo) against `mixed-l070`. That is a result for the classic evaluation, not for the network, and it is **not** used (the run is
   out by the declared rule regardless: its integer export is refused). The raw match stays in `report.json` under that run's
   `screening`, and `selection.candidates` there still lists -235 for it with `eligible: false`; `export_check_int` says why. The driver now skips the match for such a run (`e9b861c`), after the
   fact. The Leela-only arm therefore has no valid integer-format measurement; issue 144 asks for one.
2. **One restart.** The first launch ended with exit code 1 at the confirmation, **before any game was played in it**:
   `run_test.py` refused `--max-pairs` 5,000 because only 4,541 openings remain after the exclusion. The driver was changed to pass
   the longest test that is possible (`87360e5`) and relaunched from the branch checkout; every finished step (training, exports,
   screening, fine-tune and its match) was skipped. No match that had played a game was rerun. The training code is `d4343a8`
   (what `trained_at_commit` says); later commits changed only the driver and the report.
3. **Reading of the issue**: "same epochs" is 14; "3 times the epochs" is 42 for all three long runs, including the Leela-only one;
   "10% of the long schedule at a low learning rate" is 4.2 epochs at one tenth of the main rate (declared in `grid.json` before training).
4. **`--exclude-log` and `--max-pairs 4541` in the confirmation** are not in the issue's command (`--elo0 0 --elo1 10`); the exclusion
   was added so that the confirmation plays fresh openings (declared in `grid.json` before any training), and `--max-pairs` is the
   longest test that exclusion leaves. The test stopped long before that.
5. **A rehearsal** (`--smoke`: one epoch on a few shards, 3-pair matches at 300 nodes with the declared seeds, throwaway networks) was
   run before the grid to find driver faults; its folders in the private data folder (`lc0r2smoke_*`) are left in place and nothing of it is reported.
6. **`r2-best-qat` has no bench figure** (the GPU-side throughput measurement is off for it); its mean epoch throughput is 427k rows/s.
7. **The last-epoch Lichess loss is noisy**: in the three mixed runs it rises 5 to 6% over the previous epoch (for example 0.01497 to
   0.01579 for `r2-mixed-l070-long`) and the table reports that final value. The tie-break that uses it was not needed.
8. The selection effect: the winner was picked as the best of three valid candidates on the screening openings; the confirmation uses
   other openings but the same pool of 5,120.
9. The quantisation-aware fine-tune's forward pass is the integer format's arithmetic written in float (a unit test checks that it
   equals the rounded float network and that the QAT-trained network exports with a smaller rounding error than the same network
   without it); the final centipawn rounding of the integer format (nearest) is not modelled.

## Does the Leela proportion need its own arm?

The Leela share is 82.8% here against 67.4% in round 1 (the files tripled in number from 41 to 100 while the Lichess rows did not
change). My view is that it is worth one, but not as another run of this grid: the Lichess validation loss of the mixed runs (0.0158) is above
round 1's 0.0140, so the share of Lichess rows changed what the network learns about them, and whether that matters for strength is
a hypothesis these runs cannot test. A match of `r2-mixed-l070-long` against a run with the Lichess rows repeated 2 to 3 times per epoch (same Leela rows, same
schedule) would settle it, and the Leela-only arm (issue 144) is its limit. Not added here (the issue's table is fixed).

## Provenance

* Teacher: Leela Chess Zero training run test80 (the 100 files listed in `grid.json`), converter settings in
  `results/network-lc0/converter_settings.json` (unchanged); used at training time only, as labels. Nothing here is read when the
  engine chooses a move.
* Weights SHA-256 (the files stay in the private data folder):

| run | SHA-256 of `weights.npz` |
|---|---|
| `mixed-l070` of #107 (opponent) | `1dc45d5b7a9fd38440bb20815cf21532744382878bd006149683d97cd0014516` |
| `r2-mixed-l070` | `d8fec0b41390f4984a56cfb708e0b07ef3b1fe1f44ef286dd24714be7f7d23af` |
| `r2-mixed-l070-long` (final) | `2cbf2454413ba29d328717a36ab04e748f2ba53dd56ac3e995365224537abe94` |
| `r2-mixed-l100-long` | `2e001bbc2856e80fe50a517f0f9bc9cdfdc4f5e78b1323fbeef20e1bb06ddc57` |
| `r2-lc0-l070-long` | `5269aab30b5881fd632999c7d726987cbdabe9de59de2391b59d636b7ccf140a` |
| `r2-best-qat` | `dd7cff68648d67ba7537c2c361b7fe6832301630f1f1f61736f12d405125cc21` |

## Data and licence

Leela's data is under the Open Database License (contents under the Database Contents License; see
`chessbot/nn/weights/DATA_LICENCES.md`). **The product side has not decided how that applies to weights trained on it, so no weights
file and no Leela rows are committed or uploaded**; the weights stay in the private data folder and only their hashes are here.
The Lichess rows (CC0) are as for `eval_net.npz`.

## What we learn

With the same shape, all 100 files and a three times longer schedule gain about +44 and about +77 Elo over round 1's network in the
compiled core's integer format (screening, 300 pairs each, intervals about 80 Elo wide), and the confirmation on fresh openings agrees in
sign. The final network is about +140 Elo over `eval_net` at equal nodes and +273 over the classic evaluation at equal time on this
repository's ladder. The longer schedule lowers the Leela validation loss (0.01249 at 14 epochs, 0.01215 at 42, a plateau
over the last few epochs of each run); whether a still longer schedule helps is untested. The quantisation-aware fine-tune made the integer file exactly the function that was trained but gave no
measurable strength change. The Leela-only network has the lowest Leela loss and cannot be exported in the integer format as trained;
its strength in that format is unmeasured (issue 144).

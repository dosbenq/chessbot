# Stage 2b of #109 (issue 127, with 128 and 129): pruning before make, Lmp escapes, equal-time decision

Base: `e5f6fb9` (stage 2 merged). Baseline on both sides: classic evaluation, `Selective=true QsSee=true`.

**Result.** Three candidates earn "gain" at equal time on their declared seeds (`Rfp`, `Futility`,
`CheckExt`), `Lmp` and `QsDelta`+`QsDeltaChecks` do not, but **the combined set (`Rfp Futility CheckExt`) does not
earn "gain" at equal time (+22.6 [-13.0, +54.0], 300 pairs)**. By the ship rule, no new baseline is
recommended: `Selective=true QsSee=true` stays. The code ships (parts 1 to 3 hold).

## 1. Guard tests (#129), in the first commit, before any pruning code changed

`tests/test_core_pruning.py::test_the_named_guards_of_the_pruning_options` (nine rows) and the `Lmp` count rows.
Mutations (each applied to `core/search.cpp`, tests run, reverted; all caught by these rows, not only by the
digest): mate bound dropped from alpha (caught), from beta (caught), principal-line guard `!pv` dropped (caught),
`Lmp` count never reset between nodes (`static`) (caught), `Lmp` counting captures (caught). Two findings from
writing them: for `Rfp` and `Futility` the `!pv` guard is redundant (the principal chain has an open bound, so
neither fires there; only `Lmp`, which looks at no bound, shows it), and the mate-beta guard is redundant for
`Rfp` (it has its own test). The rows pass unchanged after parts 2 and 3.

## 2. Skip decided before the move is made

`quiet_move_gives_check` answers "does this quiet move give check" from the board (direct check by the
moved piece on its target with the occupancy after the move, discovered check by one of our sliders; a king move
is made to find out). A skipped move now costs neither a board nor an evaluator update.

* **Identity** ([part2-identity.json](part2-identity.json)): UCI binary of `main` at `e5f6fb9` against this change,
  options ON (`Futility`; `Lmp`; `Rfp Futility Lmp CheckExt QsDelta QsDeltaChecks`), `Selective` as each case says,
  `QsSee` on: 14,700 searches (3,500 classic cases, 700 with each network format, per option set), 3,633 start in
  check; every output line (move, score, depth, nodes) equal: 0 differ. The frozen digests of
  `tests/test_core_pruning.py` were unchanged by this part.
* Mutations of the new function (no discovered check; no knight check; pawn colour wrong; king moves ignored;
  bishop uses rook lines; occupancy without the target square): all caught.
* **Throughput, before and after** (UCI binary, classic evaluation, interleaved, 200 positions at 20,000 nodes
  20 rounds; 40 positions at 300,000 nodes, 12 rounds; median of within-round ratios to the baseline, range,
  1-minute load average): at 20,000 nodes (load 6.7 to 18.4) `Futility` 0.861 before (0.752 to 1.012), 0.861 after
  (0.704 to 0.924); `Lmp` 0.771 before (0.571 to 0.874) and 0.751 after part 3 (0.621 to 0.881). At 300,000 nodes
  (load 5.4 to 6.9) `Futility` 0.777 before (0.682 to 1.097), 0.789 after (0.696 to 1.106); `Lmp` 0.704 before (0.472
  to 1.007), 0.708 after (0.541 to 1.017). **Part 2 does not measurably speed the options up with the classic
  evaluation**: there the board of a move is one cheap copy, so the cost of the options is elsewhere
  (the extra static evaluations and check tests at shallow nodes; a skipped move is not a counted node). It
  matters for a network evaluator (one state update fewer per skipped move), not measured separately.
  A first 20,000-node run at load 8.8 to 32 gave 0.726 and 0.849 for `Futility` before and after; the second run, at
  the lower load, is the one used.

## 3. `Lmp` does not skip a quiet move of an attacked piece (#128)

Not a new option. Move quality (no games; 160 seeded positions, seed 1270300: random openings of the 5,120 set
then 0 to 24 plies of the baseline at 3,000 nodes; each side's move at 20,000 nodes judged by the baseline at
1,000,000 nodes at the root and 500,000 after the move):

| Set | Same move as reference | Mean loss (cp) | >= 100 cp | >= 300 cp | Mean depth |
|---|---:|---:|---:|---:|---:|
| baseline | 93 | 16.4 | 5 | 2 | 5.08 |
| `Lmp` before | 83 | 30.6 | 13 | 2 | 5.97 |
| `Lmp`, attacked pieces spared | 93 | 19.5 | 9 | 1 | 5.87 |
| `Futility` | 97 | 10.8 | 2 | 0 | 5.39 |

Tests: three rows (`test_lmp_does_not_skip_a_quiet_move_of_an_attacked_piece`); the mutations (exemption removed,
inverted, asking about the mover's own side) are caught. Options off is still `main`: see below.
The frozen digests that change are the two that contain `Lmp`, regenerated in their own commit.

## Options off = `main`

UCI binary of `main` at `e5f6fb9` against the final binary of this branch, every option at its default
([off-identity.json](off-identity.json)): 4,900 searches (3,500 classic cases of stage 1, selective on and off, depth
and node limits; 700 of them with each network format), 1,211 starting in check; every output line (move, score,
depth, nodes) equal: 0 differ. Whole suite after merging `origin/main`: 1026 passed, 11 skipped.
Sanitizers: UCI binary with address and undefined sanitizers (no recovery), all options on, 1,512 searches over the
classic evaluation and both network formats plus long checking lines to depth 64: clean.

## 4. Equal-time matches (`scripts/run_test.py`, `uci:<binary>@Selective=true@QsSee=true`, [matches/](matches/))

Baseline side 20,000 nodes; candidate `round(20000 x ratio)`, ratio the median of 20 interleaved rounds at the
20,000-node budget ([speed20k-b-speed.json](speed20k-b-speed.json), load 6.7 to 18.4): `Rfp` 1.014 (0.907 to 1.127),
`Futility` 0.861 (0.704 to 0.924), `Lmp` 0.751 (0.621 to 0.881), `CheckExt` 0.976 (0.820 to 1.102),
`QsDelta`+`QsDeltaChecks` 0.932 (0.804 to 1.070). Screens: `--elo0 0 --elo1 10 --max-pairs 2332 --workers 2`,
with `--exclude-log` for the seven logs of stage 2 (2,788 openings; the reviewer's logs were not available to me).
`--max-pairs 2332` is the number of openings left after that exclusion; the first launch of the five used the
default of 5,000 and was refused by the runner **before any game was played**; it was relaunched with the same
seeds. The same happened to the combined matches (excluding the five new screens too left 38 openings): relaunched
with the stage 2 logs only, before any game.

| Candidate | Seed | Nodes A / B | Pairs | W / D / L | Verdict | Relative Elo [95%] |
|---|---|---|---:|---|---|---|
| `Rfp` | 1270201 | 20,280 / 20,000 | 1,023 | 877 / 392 / 777 | gain | +17.0 [+0.1, +29.7] |
| `Futility` | 1270202 | 17,220 / 20,000 | 1,399 | 1,192 / 512 / 1,094 | gain | +12.2 [+0.1, +21.0] |
| `Lmp` (with part 3) | 1270203 | 15,020 / 20,000 | 130 | 89 / 42 / 129 | no gain | -53.9 [-166.9, +8.7] |
| `QsDelta`+`QsDeltaChecks` | 1270204 | 18,640 / 20,000 | 835 | 684 / 294 / 692 | no gain | -1.7 [-13.1, +9.9] |
| `CheckExt` | 1270205 | 19,520 / 20,000 | 1,991 | 1,680 / 698 / 1,604 | gain | +6.6 [+0.0, +13.0] |
| `Rfp Futility CheckExt` (combined) | 1270206 | 16,300 / 20,000 (ratio 0.815, 0.731 to 0.905, load 5.4 to 5.6) | 300 fixed | 263 / 113 / 224 | not gain | +22.6 [-13.0, +54.0] |
| same, integer network both sides, information only | 1270207 | 17,100 / 20,000 (ratio 0.855, 0.749 to 0.978, load 5.0 to 5.3) | 300 fixed | 319 / 110 / 171 | information | +87.5 [+48.5, +124.5] |

The three gains are small and their intervals start at the edge of zero (+0.1, +0.1, +0.0): sequential tests that ran
long (1,000 to 2,000 pairs) to reach them. `Lmp` stopped early on a large negative estimate (inflated by the early stop).

## 5. Mates ([tactics.json](tactics.json), [comb-tactics.json](comb-tactics.json); positions: `results/core-search/stage-2/mate-positions.json`)

200 proved mates in two, 200 in three. Lost / gained against the baseline, position by position (indices in the JSON),
5,000 and 20,000 nodes:

| Set | Two, 5k | Three, 5k | Two, 20k | Three, 20k |
|---|---|---|---|---|
| `Rfp` | 9 / 0 | 6 / 2 | 2 / 0 | 7 / 8 |
| `Futility` | 0 / 0 | 4 / 3 | 0 / 0 | 2 / 9 |
| `Lmp` (with part 3) | 0 / 0 | 20 / 6 | 0 / 0 | 8 / 27 |
| `CheckExt` | 10 / 1 | 19 / 20 | 0 / 0 | 18 / 21 |
| `QsDelta`+`QsDeltaChecks` | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| `Rfp Futility CheckExt` | 16 / 1 | 17 / 26 | 3 / 0 | 20 / 22 |

`Rfp` at 20,000 nodes loses 9 and gains 8: its justification under the issue's rule is "gain" at equal time on seed
1270201 (given above) together with this report.

## Decision and open points

* **Baseline recommendation: unchanged, `Selective=true QsSee=true`.** No combined set earned "gain" at equal time.
  The combined interval (-13.0 to +54.0) is compatible with the sum of the singles but 300 pairs cannot show it.
* Not covered: a longer combined match; `Rfp`+`Futility` without `CheckExt` (the weakest gainer) was not tested;
  the screens' intervals touch zero; the integer-network result (+87.5) is far from the classic one and uses margins
  tuned in classic centipawns, so it is information only; Part 2's saving applies to network evaluators and was not
  measured separately.
* Hash-move exemption: an equivalent mutant (the hash move is first), no test, as agreed.
* Four mutations survive, as in stage 2: three equivalent (a guard implied by another) and the unreachable `CheckExt` sum cap.

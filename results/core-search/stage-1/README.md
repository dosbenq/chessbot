# Stage 1 of #109: quiescence (static exchange evaluation, `QsSee`, `QsDelta`)

Base: `2f42415`. Everything here is produced by `scripts/run_core_search_stage.py`
(subcommands `see`, `identity`, `nodes`, `mates`, `tactics`, `speed`) and the tool
`core/tools/qs_check.cpp`. Seeds: SEE positions 1090001, measured positions 1090002,
mate positions 1090003, extra identity cases 1090004 (plus the parity step's 7401),
throughput positions are the measured set. These are position seeds, not match seeds.

**Option set.** The author's measurements below favoured both options on
(`Selective=true QsSee=true QsDelta=true`): the pair gains at equal nodes and at equal time.
**The product decision after review (issue 109) is `Selective=true QsSee=true` as the
baseline for stage 2.** `QsDelta` passed its gate at equal nodes and stays in the code, off
by default, but stays out of the baseline until issue 122 (exempt checking captures) is
measured. See "Independent review" at the end.

## Options

* `QsSee`: in the capture search, skip a capture whose static exchange evaluation is
  negative. Never in check. Pruned moves cost no node.
* `QsDelta`: skip a capture, never a promotion and never in check, when the stand-pat
  score plus the victim's value (an upper bound of the evaluation's material value:
  P 100, N 340, B 370, R 520, Q 1030) plus a margin of 200 centipawns is not above alpha.

Static exchange evaluation (`core/see.hpp`) uses fixed values P 100, N 300, B 300, R 500,
Q 900. X-rays, en passant and capture-promotions (to a queen) are modelled; pins and
checks are not; recapturers go cheapest first, lowest square among equals.

## Options off: identical to `main` ([identity.json](identity.json))

3,600 searches (the 2,700 of the selective parity step plus 900 more at node budgets up
to 60,000 and depths up to 7; 859 start in check, 352 end in a mate score, 1,395 stop on
the node budget, 2,690 selective): move, score, depth and node count equal in the
`search_check` built from `main` and from this branch, and in `qs_check` with the options
off, on all 3,600 (3,500 for `qs_check`, which has no material evaluator). 0 mismatches.

## UCI binaries, options off ([uci-identity.json](uci-identity.json))

The UCI binary built from `main` (`93a061c`) and from this branch, fed the same 3,500
classic-evaluation searches (selective on and off, depth and node limits, 859 starting in
check): the entire output, every `info` line and `bestmove`, is byte-equal (7,000 lines, 0
differing). The `uci` listing differs only by the two added option lines.

## SEE against exhaustive exchange search ([see.json](see.json))

20,000 seeded positions (half random playouts, half pieces thrown on the board), 58,020
captures, every legal capture. Reference: every capture on the square by any piece in any
order, either side free to stop, first capture forced, every promotion tried.

| Reference moves | Disagreements | Rate |
|---|---:|---:|
| Pseudo-legal (the model SEE implements: x-rays yes, pins no) | 40 | 0.069% |
| Legal (pins and checks respected) | 390 | 0.672% |

139 of the 390 legal disagreements change whether the capture is pruned (SEE below zero or
not). 11,949 captures have a negative SEE. The pseudo-legal disagreements come from the
fixed recapture order (one traced case: with two equal queens able to recapture, the
exhaustive search keeps the one that blocks an enemy x-ray battery in place).

## Nodes ([nodes.json](nodes.json), positions in [positions.json](positions.json))

240 ordinary positions (a line of the 5,120-opening set plus 6 to 24 more plies). Median
nodes to finish each depth, `Selective=true`, classic evaluation:

| Depth | off | QsSee | QsDelta | both |
|---:|---:|---:|---:|---:|
| 2 | 668 | 360 | 504 | 312 |
| 3 | 2,782 | 2,016 | 2,378 | 1,860 |
| 4 | 8,354 | 5,204 | 6,258 | 4,416 |
| 5 | 16,881 | 10,856 | 12,776 | 9,850 |
| 6 | 39,016 | 25,872 | 29,022 | 22,350 |
| 7 | 85,060 | 59,216 | 66,134 | 53,707 |
| 8 | 174,781 | 118,198 | 132,624 | 104,897 |

Mean completed depth, selective on: 4.72 / 5.28 / 5.08 / 5.44 in 20,000 nodes and
7.72 / 8.19 / 8.07 / 8.35 in 200,000 nodes (off / QsSee / QsDelta / both). With selective
off: 3.82 / 4.12 / 4.00 / 4.18 and 5.49 / 5.71 / 5.67 / 5.86. Depths 2 to 6 with selective
off are in `nodes.json`.

## Throughput of the tool ([speed.json](speed.json))

20,000 nodes per search on the 240 positions, 12 interleaved rounds (order rotating),
ratios taken within each round. Median nodes per second relative to off: QsSee 0.788,
QsDelta 0.830, both 0.757 (ranges 0.648 to 0.837, 0.711 to 0.877, 0.617 to 0.866). Load
average 23 to 29 on 10 cores. A node costs about a quarter more with the options on, so
about a fifth of the node saving is spent again; time to a fixed depth is still lower
(for both at depth 8: median nodes 0.60 of off, throughput 0.757, so about 0.79 of the time).

## Throughput of the UCI binary ([uci-speed.json](uci-speed.json))

Re-measured on the final binary: 100 positions to 100,000 nodes each, one process per option
set per round, 12 interleaved rounds (order rotating), `Selective=true`. Median nodes per
second 5.18 million with the options off. Median within-round ratio to off: QsSee 0.840
(range 0.619 to 0.910), QsDelta 0.871 (0.664 to 1.042), both 0.801 (0.723 to 0.933). The
machine was quiet this time: 1-minute load average 3.7 to 5.4 on 10 cores. (The earlier tool
measurement, at load 23 to 29, gave 0.788 / 0.830 / 0.757.) The time-adjusted match uses
0.8005 for both.

## Matches (equal nodes, `scripts/run_test.py`)

`uv run python scripts/run_test.py --a 'uci:<bin>@Selective=true@<opts>' --b 'uci:<bin>@Selective=true' --nodes 20000 --elo0 0 --elo1 10 --seed S --workers 2`,
the same binary on both sides, 5,120-opening set, 300-ply cap, seeds written in the pull
request before the first game. The first launch of the three used a mistyped option
separator and stopped on a usage error before any game; it was relaunched with the same
seeds (nothing else changed). Outputs: `match-see.txt`, `match-delta.txt`, `match-both.txt`.

| Candidate adds | Seed | Pairs | W / D / L | Verdict | Relative Elo, 95% confidence sequence |
|---|---|---:|---|---|---|
| `QsSee` | 1090101 | 61 | 62 / 32 / 28 | gain | +99.5 [+1.0, +946.0] |
| `QsDelta` | 1090102 | 663 | 595 / 230 / 501 | gain | +24.7 [+0.3, +51.1] |
| both | 1090103 | 81 | 82 / 34 / 46 | gain | +78.5 [+3.2, +339.4] |

The sequential test stops at the first verdict, so the intervals of the short runs are wide;
they exclude 0 but say little about size.

## Time-adjusted check ([time-adjusted.json](time-adjusted.json))

Both options on, seed 1090104, run with the arena directly (`time-adjusted` subcommand of
`scripts/run_core_search_stage.py`; `run_test.py` cannot give the sides different budgets,
issue #100). The reference (`Selective=true` alone) gets 20,000 nodes, the candidate 16,010
(20,000 x the measured 0.8005). 200 fresh colour-reversed pairs, excluding the 805 openings
the three screens played. 208 wins, 54 draws, 138 losses, no forfeits: score 0.5875, 95%
interval 0.544 to 0.631 (paired t, 199 degrees of freedom), **+61.4 relative Elo [+30.7,
+93.2]**. Gain at equal time on this ladder (relative, not absolute).

## Tactics ([tactics.json](tactics.json), positions in [mate-positions.json](mate-positions.json))

79 positions where the search with every option off and selective off finds a mate in two
at depth 4, all 79 proved by exhaustive python-chess search (0 refuted); 80 where it
finds a mate in three at depth 6 (labelled by the search alone; credit is a first move
after which the same search at depth 6 sees the mate). Found, at 5,000 / 20,000 nodes,
selective on, options off / QsSee / QsDelta / both:

| | Mate in two | Mate in three |
|---|---|---|
| 5,000 nodes | 75 / 78 / 79 / 79 | 32 / 33 / 32 / 31 |
| 20,000 nodes | 79 / 79 / 79 / 79 | 59 / 60 / 61 / 60 |

Selective off is in `tactics.json`; on this set, in total, no option set finds fewer at 20,000 nodes. The reviewer's proved set shows `QsDelta` losing individual mates (see "Independent review" and issue 122).

Fixed-depth comparison with the unpruned capture search (`tactics.json`, 240 positions,
depths 2 to 8, selective on): no mate score differs. For both options the score differs
in 14 (depth 2) rising to 50 (depth 8) of 240 positions and the best move in 6 to 20, by a
median of 5 to 24 centipawns, at most 260 (one position at depth 4, QsDelta). Each
difference is a capture pruned in some capture search that the unpruned search plays;
that it matters is the whole risk of pruning. Where the score differs, the pruned score
is nearer the depth 8 unpruned score in 5 of 18 positions at depth 4 for QsSee, and in
14 of 28 at depth 6. Two were traced to the exact capture (a tracing build that prunes only the named capture):

* Depth 1, the 100 cp swing (position after 1...Bxg4 in the first position of the set with a
  large difference): White's best is Bxf7+. In the line Bxf7+ Ke7 cxd4, Black's ...Nxe4 is
  pruned by `QsSee` (exchange value -200: Ng5xe4 retakes). Pruning it alone changes the root
  score from -1008 to -908. The exchange value is wrong for the move because the retaking
  knight is what guards the bishop on f7: after ...Nxe4 Nxe4 Kxf7 Black comes out a pawn
  ahead. SEE looks at one square only, and this is the case it cannot see. The unpruned
  score is right here; by depth 8 the unpruned and pruned scores are 939 and 922.
* The 260 cp difference (QsDelta, depth 4, the position `r6r/1pQBkpbp/3p1p2/p3p3/5B2/7P/PPP2PP1/2KR2NR w - - 1 17`):
  of 4,039 distinct pruned captures, pruning only Qxf7 in the line Bc6 Kf8 Bd5 exf4 (the
  queen takes the f7 pawn, supported by the bishop on d5, a checkmate) reproduces the
  change by itself: best move d7c6 with 1981 becomes d7c8 with 1721. Delta pruned it because
  the stand-pat score plus a pawn plus 200 did not reach alpha; it does not see that the
  capture mates. At greater depth the pruned choice is the right one: from depth 5 both
  searches play d7c8 with a forced mate in three (29995), so d7c6 was the wrong move and
  1981 an overvalued score, and the pruned depth-4 move is the better move. That is not a
  point in favour of pruning mating captures: `QsDelta` does skip a capture that mates when
  the stand-pat is far below alpha (here in a line that was not best), which is its known
  weakness; the mate-finding sets above show no loss from it.

The other differences were not traced one by one.

## Independent review

Numbers from the independent review of this pull request (Claude Opus), not produced by the
author:

* Throughput, both options vs off: 0.777 (range 0.68 to 0.90).
* Match X, both vs off at equal time (15,533 vs 20,000 nodes), seed 1110201: 292 / 102 / 206
  over 300 pairs, +50.1 [+26.1, +74.6].
* Match Y, `QsDelta` vs off at equal nodes, seed 1110202: 212 / 72 / 152 over 218 pairs, gain,
  +48.1 [+0.9, +116.4].
* Match Z, both vs `QsSee` alone at equal time, seed 1110203: 158 / 63 / 179 over 200 pairs,
  -18.3 [-43.3, +6.6]: no measurable change.
* SEE against the reviewer's own evaluator: 2 disagreements in 35,588 captures under the stated
  model, 115 (0.32%) against fully legal play.
* 120 mates in three proved by exhaustive search: `QsDelta` loses mates that the unpruned capture
  search finds (12 lost, 6 gained at 5,000 nodes; 3 lost, 17 gained at 20,000 nodes), and a
  variant that never prunes checking captures loses none. This is the subject of issue 122.

Hence the baseline for stage 2 is `Selective=true QsSee=true`.

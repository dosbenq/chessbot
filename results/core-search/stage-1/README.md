# Stage 1 of #109: quiescence (static exchange evaluation, `QsSee`, `QsDelta`)

Base: `2f42415`. Everything here is produced by `scripts/run_core_search_stage.py`
(subcommands `see`, `identity`, `nodes`, `mates`, `tactics`, `speed`) and the tool
`core/tools/qs_check.cpp`. Seeds: SEE positions 1090001, measured positions 1090002,
mate positions 1090003, extra identity cases 1090004 (plus the parity step's 7401),
throughput positions are the measured set. These are position seeds, not match seeds.

**Status: the equal-node and time-adjusted matches are not in this directory yet.** They
need the two UCI option rows, which wait for the pull request that holds `core/main.cpp`.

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

## Throughput ([speed.json](speed.json))

20,000 nodes per search on the 240 positions, 12 interleaved rounds (order rotating),
ratios taken within each round. Median nodes per second relative to off: QsSee 0.788,
QsDelta 0.830, both 0.757 (ranges 0.648 to 0.837, 0.711 to 0.877, 0.617 to 0.866). Load
average 23 to 29 on 10 cores. A node costs about a quarter more with the options on, so
about a fifth of the node saving is spent again; time to a fixed depth is still lower
(for both at depth 8: median nodes 0.60 of off, throughput 0.757, so about 0.79 of the time).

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

Selective off is in `tactics.json`; no option set finds fewer at 20,000 nodes.

Fixed-depth comparison with the unpruned capture search (`tactics.json`, 240 positions,
depths 2 to 8, selective on): no mate score differs. For both options the score differs
in 14 (depth 2) rising to 50 (depth 8) of 240 positions and the best move in 6 to 20, by a
median of 5 to 24 centipawns, at most 260 (one position at depth 4, QsDelta). Each
difference is a capture pruned in some capture search that the unpruned search plays;
that it matters is the whole risk of pruning. Where the score differs, the pruned score
is nearer the depth 8 unpruned score in 5 of 18 positions at depth 4 for QsSee, and in
14 of 28 at depth 6. These differences were not traced one by one.

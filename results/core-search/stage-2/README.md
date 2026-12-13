# Stage 2 of #109: shallow-depth pruning and the check extension

Base: `fbe60b6` (stage 1 merged). Baseline on both sides of every comparison: classic evaluation,
`Selective=true QsSee=true`. Everything below comes from `scripts/run_core_search_stage.py`
(`nodes2`, `mates2`, `tactics2`, `uci-identity2`, `uci-speed2`), the tool `core/tools/qs_check.cpp`,
and `scripts/run_test.py` for every match.

**Recommended set, one line: none. `Selective=true QsSee=true` stays the baseline.** Three options
earn "gain" at equal nodes (`Rfp`, `Futility`, `CheckExt`), so does `QsDelta`+`QsDeltaChecks`, but the
recommended pair `Futility`+`CheckExt` loses at equal time (-41.3 [-77.8, -1.0]); `Lmp` does not earn
"gain" even at equal nodes, and `Rfp` loses more proved mates than it gains. A negative result.

## Options, margins and limits (all off by default)

| Option | Rule | Why |
|---|---|---|
| `Rfp` | depth <= 4: return `eval - 200 * depth` if that is >= beta | 100 per ply lost 3 of 79 proved mates at 20,000 nodes on stage 1's set, 150 lost 2, 200 lost none (tuned on stage 1's positions and mates, not on this stage's report set); depths 5 and 6 changed the node count to depth 6 by 0.05% |
| `Futility` | depth <= 3: skip a quiet, non-promoting, non-checking move (not the first, not the hash move, not once the best score is a mated score) when `eval + 50 + 150 * depth <= alpha` (200, 350, 500) | a quiet move moves the evaluation by positional terms; the capture search settles material at the horizon |
| `Lmp` | depth <= 4: after `3 + depth^2` quiet moves (4, 7, 12, 19) skip the other quiet, non-promoting, non-checking moves (not the hash move) | generous because the quiet order is only history |
| `CheckExt` | one ply at a node in check while `ply < 2 * iteration depth` and `ply + depth + 1 <= 96` | the iteration cap bounds the first iteration (which cannot abort), the sum cap bounds every line to 96 plies; later iterations still stop at the node budget |
| `QsDeltaChecks` | with `QsDelta`, a capture that gives check is not delta-pruned | issue 122 |

Common guards for `Rfp`, `Futility`, `Lmp`: not in check; neither alpha nor beta a mate score (the open
bounds of plus or minus 1,000,000 are not mate scores, but `Rfp` needs a finite beta and `Futility` a
finite alpha); not a principal node. **Principal node:** this search has no null-window principal
variation search, so "beta - alpha > 1" would hold almost everywhere. A node is principal when it is on the
chain of first moves from the root (the first root move, which is the previous iteration's best move, and
below it each node's first move, all searched with the full window); nothing on that chain is pruned.
Limit: a root move that is searched later and turns out best was not protected while it was searched;
the root does not re-search it. (I did not count how many shallow nodes are principal under the other
possible definitions.) The static evaluation comes from the evaluator seam, once per node, before any
move is made, shared with the null-move test; it works for the classic evaluation and both network formats.

## With every new option off: the engine of `main`

* **UCI binaries** (`origin/main` against this branch, [uci-identity.json](uci-identity.json)): 9,800 searches
  (the 3,500 classic cases of stage 1, selective on and off, depth and node limits, QsSee off and on; and
  700 of them again with the float network and again with the integer network, QsSee off and on), 2,422
  starting in check, 987 ending in a mate score. Every output line (`info`, `bestmove`) is equal, 0 lines
  differ, with the new options at their default and with them set to false. `uci` differs only by the five
  added option lines.
* The existing parity steps and the whole suite pass: 1010 passed, 11 skipped
  (`uv run pytest -q`, after merging `origin/main`).

## Tests and mutations

`tests/test_core_pruning.py` (new, 24 tests): options listed off by default, `false` equals the default,
determinism, node savings, `CheckExt` neutral where no check can occur, finds three proved mates in two at
depth 2 that depth 2 alone misses, bounded on four checking positions (depth 1 to 3 unlimited, depth 64 to a
node budget), `QsDeltaChecks` keeps checking captures, two positions fixing the `Rfp` depth ceiling, a digest
of 880 searches per option set over a seeded set (checks, near mates, thrown-on-the-board positions) that
changes with any margin, limit, guard or sign, and the sanitizer run. `tests/test_core_quiescence.py` has
the two tests of #123 (promotions, even trades) and a test of the t quantile.

Mutations applied to `core/search.cpp`, the tests run, the mutation reverted (`23` caught, `4` survive):

| Mutation | Result |
|---|---|
| QsDelta prunes a promotion; QsSee prunes an even trade | caught by the two new quiescence tests (3 positions each fail) and by the digests |
| Rfp: prune when in check; margin sign; depth limit +1; depth limit -1; prune on the principal line | caught |
| Futility: margin sign; depth limit +1; prunes checks; prunes promotions; prune when in check | caught |
| Lmp: off by one; depth limit +1; ignores a mated best score; limit too small | caught |
| CheckExt: extend when not in check; no ply cap | caught |
| QsDeltaChecks ignored; inverted | caught |
| bound guard: mate alpha allowed; mate beta allowed; principal flag never set | caught |
| **survive:** Rfp without its own mate-beta test; Futility without `index > 0`; Futility without its own mate-alpha test | equivalent: each is implied by another guard that stays (`not_mate_bound`, `best_score > -mate_bound`) |
| **survives:** `CheckExt` sum cap raised by 1,000 | not reachable by a test: it only matters at 95 plies, after about 50 extended plies in a row at depth 50 or more; it is a bounds guard for `killers_` |

Sanitizers: the UCI binary built with `-fsanitize=address,undefined -fno-sanitize-recover=all`, all
options on (`Selective QsSee QsDelta QsDeltaChecks Rfp Futility Lmp CheckExt`), 1,512 searches over the
classic evaluation and both network formats plus long checking lines to depth 64, no report; the same in
`tests/test_core_pruning.py` through the tool.

## Nodes ([nodes.json](nodes.json), [set-nodes.json](set-nodes.json))

240 positions of stage 1 (seed 1090002), `Selective=true QsSee=true` plus the option, median nodes to finish
each depth; mean completed depth in 20,000 and in 200,000 nodes.

| Set | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 20k | 200k |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline | 360 | 2,015 | 5,204 | 10,856 | 25,871 | 59,216 | 118,197 | 251,605 | 563,428 | 5.28 | 8.19 |
| `Rfp` | 328 | 1,946 | 4,117 | 9,425 | 20,585 | 47,293 | 90,614 | 198,949 | 413,746 | 5.55 | 8.57 |
| `Futility` | 360 | 1,504 | 3,837 | 8,133 | 19,143 | 39,839 | 79,948 | 172,293 | 379,612 | 5.69 | 8.73 |
| `Lmp` | 315 | 1,149 | 2,917 | 6,015 | 13,187 | 29,808 | 65,666 | 135,226 | 285,398 | 6.08 | 9.07 |
| `CheckExt` | 393 | 2,245 | 6,509 | 14,398 | 33,287 | 81,913 | 184,072 | 419,186 | 871,175 | 4.97 | 7.64 |
| `QsDelta`+`QsDeltaChecks` | 329 | 1,909 | 4,498 | 10,020 | 23,008 | 54,372 | 108,718 | 232,992 | 509,415 | 5.40 | 8.32 |
| `Rfp Futility Lmp CheckExt` | 273 | 1,033 | 2,519 | 5,367 | 12,255 | 29,667 | 66,160 | 142,154 | 304,207 | 6.12 | 9.03 |
| `Futility`+`CheckExt` | 384 | 1,606 | 4,440 | 9,485 | 21,762 | 52,218 | 117,787 | 255,260 | 508,771 | 5.40 | 8.22 |

## Tactics ([tactics.json](tactics.json), [set-tactics.json](set-tactics.json), positions in [mate-positions.json](mate-positions.json))

200 mates in two and 200 mates in three, each proved by exhaustive search with python-chess (seeds 1090208
and 1090209; 14,000 seeded playout positions each; the engine with every option off only proposed them: 206
and 230 proposals, 0 refuted, 0 of the mates in three had a mate in two or less). A mate in two is found when
the move is one of the proved mating first moves (all of them were computed); a mate in three when the move
returned forces mate within three, proved exhaustively on that move. Lost and gained are counted position by
position against the baseline (the position lists are in the JSON); budgets 5,000 / 20,000 nodes. Found by
the baseline: mates in two 199 / 200, in three 102 / 133.

| Set | Mates in two lost / gained | Mates in three lost / gained |
|---|---|---|
| `Rfp` | 9 / 0 and 2 / 0 | 6 / 2 and 7 / 8 |
| `Futility` | 0 / 0 and 0 / 0 | 4 / 3 and 2 / 9 |
| `Lmp` | 0 / 0 and 0 / 0 | 21 / 10 and 7 / 30 |
| `CheckExt` | 10 / 1 and 0 / 0 | 19 / 20 and 18 / 21 |
| `QsDelta`+`QsDeltaChecks` | 0 / 0 and 0 / 0 | 0 / 0 and 0 / 0 |
| `Rfp Futility Lmp CheckExt` | 11 / 1 and 3 / 0 | 16 / 28 and 21 / 24 |
| `Futility`+`CheckExt` | 10 / 1 and 0 / 0 | 17 / 25 and 14 / 23 |

`Rfp` at 20,000 nodes loses 9 proved mates and gains 8: it loses more than it gains, so by the rule of the
issue it is out of the set whatever its Elo.

## Matches (`scripts/run_test.py`, `scratch` binary built from this branch, [matches/](matches/))

All with `--workers 2`; spec `uci:<binary>@Selective=true@QsSee=true` plus the option on side A, side B the
baseline. Screens: `--nodes 20000 --elo0 0 --elo1 10 --seed S` (sequential, stops at its verdict). Intervals
are the 95% confidence sequences of the runner. No match was relaunched.

| Candidate | Seed | Pairs | W / D / L | Verdict | Relative Elo [95%] |
|---|---|---:|---|---|---|
| `Rfp` | 1090201 | 440 | 387 / 179 / 314 | gain | +28.9 [+0.3, +58.5] |
| `Futility` | 1090202 | 16 | 21 / 5 / 6 | gain | +176.7 [+8.5, +1232.2] |
| `Lmp` | 1090203 | 39 | 21 / 10 / 47 | no gain | -120.4 [-1037.7, +8.0] |
| `CheckExt` | 1090204 | 1,155 | 990 / 437 / 883 | gain | +16.1 [+0.0, +33.6] |
| `QsDelta`+`QsDeltaChecks` | 1090205 | 1,222 | 1,045 / 459 / 940 | gain | +14.9 [+0.1, +27.2] |

The short runs (`Futility`, `Lmp`) have very wide intervals: they say the sign, not the size.

**Throughput** ([uci-speed.json](uci-speed.json)): UCI binary, 60 positions of the stage 1 set at 300,000
nodes each, one process per set per round, 12 interleaved rounds (order rotating), ratios within each round,
classic evaluation. 1-minute load average 2.9 to 4.3 on 10 cores (no other match of mine was running).
Median nodes per second relative to the baseline (range): `Futility`+`CheckExt` 0.727 (0.509 to 0.741), `Futility` 0.799
(0.771 to 0.811), `CheckExt` 0.951 (0.854 to 0.969), `Rfp` 1.016 (0.706 to 1.043), `Lmp` 0.706 (0.533 to
0.721), `QsDelta`+`QsDeltaChecks` 0.930 (0.918 to 0.964). The pruning options make the child board and push
the evaluator state for a move they then skip, and a skipped move is not a counted node.

**Equal-time confirmation** of the recommended pair `Futility`+`CheckExt` (the pair chosen before this
match from the screens and the tactics: both gained at equal nodes and neither loses more proved mates than
it gains), seed 1090206: `--fixed-pairs 300 --nodes-a 14540 --nodes-b 20000` (20,000 x 0.727),
`--exclude-log` for the five screen logs in [matches/](matches/): 206 / 117 / 277, **-41.3 [-77.8, -1.0]**:
it loses at equal time. The throughput ratio carries noise (one round at 0.509), but the loss is not a
small effect.

**Informational, integer network** (seed 1090207, `--fixed-pairs 200`, both sides
`EvalFile=<eval_net.npz exported with --format int>`, measured throughput of the pair with that network 0.776
(40 positions, 12 rounds, load 3.4 to 4.8, [net-speed.json](net-speed.json)), so 15,520 against 20,000 nodes):
189 / 61 / 150, +34.0 [-14.3, +91.1]: no measurable change.

## Decisions

* **Recommended set: none.** The pair failed its equal-time gate. `Rfp` and `Lmp` are out for the reasons
  above; `QsDelta`+`QsDeltaChecks` earned "gain" at equal nodes and loses no proved mate, but no declared
  seed measures it alone at equal time (its throughput ratio is 0.93), so it is not in the set; issue 122's
  question (are checking captures the problem) is answered for mates (0 lost) and open for equal time.
* Follow-up filed: issue 127 (decide the skip before making the move, to take the 20% cost of `Futility`
  and the 29% cost of `Lmp` back), `status:triage`.
* Issue 123: the two test gaps are closed and each fails under its mutation (above); the third box
  (`time-adjusted` with `--pairs`, any pair count, raw results before statistics) is also fixed in
  `scripts/run_core_search_stage.py`, with a test of the quantile.
* The 240 positions are those of stage 1; throwaway: one pair on seed 424242 with an earlier build, only to
  check the spec syntax.

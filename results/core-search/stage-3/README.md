# Stage 3 of #109: move ordering in the compiled core

Base: `8e308b2` (then `origin/main` merged before review). Baseline on both sides of every match:
`Selective=true QsSee=true Rfp=true Futility=true CheckExt=true`, integer network made from the shipped `eval_net.npz`
(`export_net_for_core.py --format int`) as `EvalFile`, except where a row says classic. Relative Elo is on this
repository's own ladder, never absolute.

**Result.** Two of the five options earned "gain" on their own screens (`CounterMove`, `SeeOrder`). Their set earns
"gain" at equal time on the gate seed 1090316 (+10.8 [+0.1, +18.6], 1,771 pairs) and loses no proved mate at
20,000 nodes (0 lost, 0 gained). **The size match does not confirm it**: 500 fixed pairs on fresh openings give
+2.4 [-20.0, +23.2], which includes zero. The gate as written is met; the effect, if real, is of the size the
sequential test was built to detect (+10) and no more. `Lmp` still loses on top of better ordering (-83.2).
Recommended set: `CounterMove` + `SeeOrder`; the decision is the product side's.

## Options (`core/search.cpp`, `core/docs/uci.md`)

Five options, each off by default, each independent. With all off the core is bit for bit `main` (below).

| Option | What it does | Constants and why |
|---|---|---|
| `HistoryMalus` | A quiet move that causes a cut-off gets a bonus; the quiet moves searched before it at that node (first 64) get the same amount taken away; history uses a bounded update `h += b - h*|b|/16384` | bonus `16 d^2`, at most 1,600 (depth 10), a tenth of the limit 16,384, so ten cut-offs of one move at depth 10 take a score to about two thirds of its limit; malus equal and opposite |
| `CounterMove` | Table (side to move, previous move's piece and target) -> last quiet move that cut after it; scored 750,000 | between the second killer (800,000) and history (at most 700,000); a counter move that is also a killer keeps the killer score |
| `ContHistory` | Table (side to move, previous move's piece and target, this move's piece and target), 16-bit, same bounded update, bonus on a cut-off and malus on the tried quiet moves; added to the history in the ordering | same bonus as above. It takes its own malus whenever it is on (see deviations). `qs_check` also has `conthist2` (second table, two plies back), measured, not offered over UCI |
| `SeeOrder` | A capture with negative static exchange value (`see.hpp`) is scored `-1,000,000 + MVV-LVA`, below every quiet move; other captures stay ahead of the killers | -1,000,000 is below any quiet score (history and continuation terms stay within +-50,000); main search only |
| `ThreatOrder` | Our knights, bishops, rooks and queens attacked by a cheaper piece (P 100, N=B 300, R 500, Q 900) or attacked and undefended: a quiet move of one of them to a square not in the same danger scores `710,000 + 10 x (1, 3, 3, 5, 9)` | above history, below killers and counter move; pawns (cannot step back) and the king (its threats are checks) are not included |

All act in the main search only; the capture search orders as before (its check evasions read the history table).
No option changes which moves a node may search; null-move pruning, reductions and the stage 2 options depend on the
order, so they act differently. Tables are per search, so same position and limits give the same move, score and nodes.

## Identity with the options off

UCI binary of `main` (`8e308b2`) against the final binary, every new option at its default and, for the branch, set
explicitly to false ([off-identity.json](off-identity.json)): 9,800 searches (3,500 classic cases of stage 1, selective
on and off, depth and node limits; 700 of them with each network format, each both with `QsSee` off and on), 2,422
starting in check, 987 ending in a mate score; every output line (move, score, depth, nodes) equal: **0 differ**.
With the match baseline on (`Rfp Futility CheckExt`, and the whole stage 2 set `Rfp Futility Lmp CheckExt QsDelta
QsDeltaChecks`) the same 9,800 searches against `main`: **0 differ** ([on-identity.json](on-identity.json)).
The UCI listing gains the five option lines and nothing else.

## Ordering quality, no games

240 positions of stage 1. Cut-off figures: classic evaluation through `qs_check --order` (built with
`-DCORE_ORDER_STATS`; not in the UCI binary), iterative search to depth 8 summed over the positions, main-search nodes only;
the index counts moves in the ordered list (skipped moves included). Nodes and depth: classic evaluation through
`qs_check` ([nodes.json](nodes.json), [order.json](order.json)); baseline `Selective QsSee Rfp Futility CheckExt`.

| Set | Cut-offs where the first move cut | Mean index of cutting move | Nodes to depth 8 (median) | Nodes to depth 10 (median) | Mean depth in 20,000 nodes | in 200,000 |
|---|---:|---:|---:|---:|---:|---:|
| baseline | 88.0% | 0.288 | 97,802 | 424,438 | 5.63 | 8.48 |
| `HistoryMalus` | 88.3% | 0.276 | 94,032 | 430,305 | 5.62 | 8.55 |
| `CounterMove` | 88.0% | 0.286 | 96,812 | 413,372 | 5.63 | 8.48 |
| `ContHistory` | 88.0% | 0.282 | 96,288 | 425,460 | 5.63 | 8.51 |
| `ContHistory`, two plies (tool only) | 88.1% | 0.279 | 96,558 | 422,555 | 5.61 | 8.56 |
| `SeeOrder` | 95.9% | 0.123 | 86,332 | 382,438 | 5.74 | 8.60 |
| `ThreatOrder` | 88.0% | 0.274 | 94,394 | 418,812 | 5.65 | 8.56 |
| all five (`ContHistory` one ply) | 96.1% | 0.100 | 88,280 | 378,615 | 5.75 | 8.65 |

The same nodes and depth figures with the **integer network** through the UCI binary ([uci-nodes.json](uci-nodes.json)):

| Set | Nodes to depth 8 | Nodes to depth 10 | Mean depth in 20,000 | in 200,000 |
|---|---:|---:|---:|---:|
| baseline | 107,972 | 523,928 | 5.48 | 8.32 |
| `HistoryMalus` | 109,601 | 477,277 | 5.48 | 8.38 |
| `CounterMove` | 108,614 | 492,822 | 5.49 | 8.34 |
| `ContHistory` | 110,074 | 498,090 | 5.50 | 8.36 |
| `SeeOrder` | 104,418 | 498,916 | 5.56 | 8.40 |
| `ThreatOrder` | 112,798 | 525,870 | 5.49 | 8.33 |
| all five | 104,332 | 487,300 | 5.60 | 8.37 |

Reading: only `SeeOrder` changes the first-move share (88% to 96%); it was ordering losing captures before the killers. The
history options move the mean index by 0.01 to 0.02. No option showed "no improvement at all", so no screen was skipped.
`ThreatOrder` was slightly worse than baseline in nodes to depth 8 with the network.

## Throughput

UCI binary, integer network, 60 positions at 20,000 nodes each, **48 interleaved rounds** (the order of the sets rotates),
median of within-round ratios to the baseline, range over rounds, 1-minute load average
([single48speed.json](single48speed.json), [setspeed.json](setspeed.json), [classicspeed.json](classicspeed.json)).
The machine was shared with other jobs; the ranges are wide and the medians are good to a few percent at best.

| Set | Ratio (median) | Range | Load |
|---|---:|---|---|
| `HistoryMalus` | 0.993 | 0.756 to 1.349 | 2.77 to 4.76 |
| `CounterMove` | 1.014 | 0.655 to 1.530 | same run |
| `ContHistory` | 0.947 | 0.759 to 1.346 | same run |
| `SeeOrder` | 0.992 | 0.722 to 1.267 | same run |
| `ThreatOrder` | 0.969 | 0.736 to 1.208 | same run |
| all five | 0.822 | 0.705 to 1.141 | same run |
| `CounterMove` + `SeeOrder` | 0.934 | 0.739 to 1.255 | 2.18 to 3.23 |
| `CounterMove` + `SeeOrder` + `Lmp` | 0.728 | 0.531 to 1.003 | same run |
| `CounterMove` + `SeeOrder`, classic evaluation | 0.902 | 0.420 to 1.211 | 2.01 to 4.12 |

A first run of 16 rounds ([singlespeed.json](singlespeed.json), load 2.7 to 3.1, taken before any game) gave ratios from 0.979
to 1.052 for the five singles and 0.849 for all five; I measured again with 48 rounds because a ratio above 1.0 for an
option that adds work is noise, and used the 48-round medians for the node budgets. Nothing else of mine ran during either
measurement.

## Matches (`scripts/run_test.py`, [matches/](matches/))

Command shape: `--a 'uci:<core>@EvalFile=<int net>@Selective=true@QsSee=true@Rfp=true@Futility=true@CheckExt=true@<Opt>=true'
--b '<same without the option>' --nodes-a <round(20000 x ratio)> --nodes-b 20000 --seed <seed> --workers 2`, screens with
`--elo0 0 --elo1 10 --max-pairs 2822`, fixed ones with `--fixed-pairs N`. Seeds as declared on the issue before any game.
Each log holds the exact commit and a game digest.

| Candidate | Seed | Nodes A / B | Pairs | W / D / L | Verdict | Relative Elo [95%] |
|---|---|---|---:|---|---|---|
| `HistoryMalus` | 1090311 | 19,860 / 20,000 | 695 | 518 / 302 / 570 | no gain | -13.0 [-32.9, +9.5] |
| `CounterMove` | 1090312 | 20,290 / 20,000 | 1,445 | 1,182 / 596 / 1,112 | gain | +8.4 [+0.1, +17.1] |
| `ContHistory` | 1090313 | 18,950 / 20,000 | 390 | 296 / 150 / 334 | no gain | -16.9 [-52.5, +9.0] |
| `SeeOrder` | 1090314 | 19,840 / 20,000 | 719 | 609 / 303 / 526 | gain | +20.1 [+0.5, +39.8] |
| `ThreatOrder` | 1090315 | 19,380 / 20,000 | 1,330 | 1,071 / 504 / 1,085 | no gain | -1.8 [-11.5, +9.8] |
| `CounterMove` + `SeeOrder` (gate) | 1090316 | 18,690 / 20,000 | 1,771 | 1,470 / 712 / 1,360 | **gain** | +10.8 [+0.1, +18.6] |
| same, size, fixed length | 1090317 | 18,690 / 20,000 | 500 | 402 / 203 / 395 | n/a | +2.4 [-20.0, +23.2] |
| set + `Lmp` against the set | 1090318 | 14,550 / 18,690 | 300 | 180 / 99 / 321 | n/a | -83.2 [-118.5, -27.3] |
| set against baseline, classic evaluation, information only | 1090319 | 18,030 / 20,000 | 300 | 253 / 126 / 221 | information | +18.5 [-7.7, +49.8] |

Intervals of sequential rows are 95% confidence sequences, valid at the stopping point; fixed rows are intervals by opening pairs.
The three "gain" verdicts stopped with the lower end at +0.1 to +0.5: they are the edge of the test, not large effects.
The gate match (1090316) and the size match (1090317) disagree by about 8 Elo; both are compatible with an effect of
a few Elo and with zero. The set's ratio (0.934) rests on a noisy throughput measurement: at ratio 1.0 the candidate would
have had 20,000 nodes.

Openings. The 5,120-opening set cannot be excluded twice over: the logs of stages 2 and 2b together cover 5,086 of them
(34 left), so the preferred exclusion was impossible. Screens (seeds 1090311 to 1090315) exclude the seven stage 2b logs
(2,298 openings, 2,822 left) and overlap stage 2's. The gate match excludes the five screens (2,452 openings, 2,668 left).
1090317 excludes the gate match and the two gaining screens (3,572 openings); 1090318 additionally excludes 1090317
(4,072); 1090319 also excludes 1090318 (4,372). The screens overlap each other (each is a different shuffle of the
same pool). **Relaunches before any game:** the first launch of 1090317 was refused by the runner (`--fixed-pairs 500` is
not reportable with the 897 openings left after excluding all five screens and 1090316; it needs at least about 1,200),
and the first launches of 1090318 and 1090319 were refused because the log they excluded did not exist yet; all three
were relaunched with the exclusions above and the same seeds. No match that played a game was run again.

`Lmp` (declared question: does late-move pruning work once ordering is better?): no. It lost -83.2 [-118.5, -27.3] at equal time
against the set, in the same range as stage 2b.

## Mates (proved mates of `results/core-search/stage-2/`, integer network, baseline against the set; [tactics.json](tactics.json))

200 proved mates in two, 200 in three. Found by the move criterion of the stage script; position indices are in the JSON.

| Budget | Baseline two / three found | Set two / three found | Two lost / gained | Three lost / gained |
|---|---|---|---|---|
| 5,000 | 159 / 110 | 158 / 111 | 1 / 0 | 0 / 1 |
| 20,000 | 181 / 127 | 181 / 127 | 0 / 0 | 0 / 0 |
| 100,000 | 196 / 155 | 196 / 156 | 0 / 0 | 2 / 3 |

At 20,000 nodes the set loses none and gains none. (Counts differ from the product side's "reports a mate score" figures
because this criterion proves the returned move.) The single options are in the JSON (`counter`, `seeorder`).

## Tests, mutations, sanitizers

* `tests/test_core_ordering.py`: a model of the ordering written from the issue replays the trace of each search (every
  move of every node, with the killers, history, counter-move and continuation tables rebuilt from the cut-offs) and
  demands every score equal; options alone and in sets (`test_every_ordering_score_equals_the_model`), plus a test that
  names each option: `SeeOrder` searches a losing capture after the quiet moves in a fixed position and keeps a winning
  one first; `ThreatOrder` puts the escapes of an attacked knight first, not to a square a pawn attacks, and ignores an
  attacked pawn; `HistoryMalus` produces negative scores and reaches the bonus cap at depth 8 and more; `CounterMove`
  scores 750,000 only with the option; `ContHistory` fades through its own malus; plus UCI listing, `false` = default,
  determinism, frozen digests, sanitizers of the tool.
* Whole suite after merging `origin/main` (`32e6e90`): 1115 passed, 19 skipped.
* Mutations ([mutations-part1.json](mutations-part1.json), [mutations-part2.json](mutations-part2.json)): 26 mutations of
  `core/search.cpp` (malus sign, no malus, no gravity, bonus constant and cap, captures in the tried list, counter score
  and table index, continuation table index, update and read, `SeeOrder` threshold and base, `ThreatOrder` destination,
  pawns, equal value, undefended, score band, piece term, attack occupancy), each run against the ordering tests with the
  frozen digests deselected: **all 26 caught**, by the named tests, not only the digests. Two entries of part 1 did not apply
  (the text had moved after a change); they were rewritten and run in part 2. The first run of the bonus-cap mutation
  survived (no test reached depth 8); the deep test was added and it is now caught.
* Sanitizers: UCI binary built with address and undefined sanitizers (no recovery), all options on (`Selective QsSee
  QsDelta QsDeltaChecks Rfp Futility Lmp CheckExt` and the five new), 666 searches (222 each with the classic evaluation, the
  float network and the integer network; depth 4, 4,000 nodes, and two checking positions to depth 64): clean.

## Deviations from the specification, and what is uncertain

* **`ThreatOrder`** excludes pawns and the king, needs the destination to be safe, and ranks behind the killers and the counter
  move: my reading of "ahead of the other quiet moves" and of #128's fix. It did not earn a gain.
* **`ContHistory` takes its own malus** whenever it is on, even without `HistoryMalus`: a bounded table fed only bonuses
  saturates and never fades. A first version had the malus only with `HistoryMalus`; I changed it before any game and
  regenerated everything measured. Two plies back exists in the core and in `qs_check` (`conthist2`), not over UCI, because it
  was no better in the ordering report.
* Cut-off counters are measured with the classic evaluation (the tool has no network); the node and depth figures are given for both
  evaluators. The index counts skipped moves.
* The set that earned "gain" is two options, so 1090316 used the set, not a best single option.
* The stage script's `time-adjusted` helper (stage 1) still hard-codes its old baseline; it is superseded by `run_test.py` and was
  not used. `uci-speed2`, `tactics2` (now through the UCI binary with `--eval-file`), `nodes2`, `order`, `uci-nodes` take `--baseline`.
* The size match disagrees with the gate match (see above); the 48-round throughput medians have ranges of 0.5 to 1.5.

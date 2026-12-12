# Neural evaluation vs hand-written evaluation (issue #4)

**Verdict: ships.**

Ratings are relative to this repository's own baseline, not absolute. Elo is for the neural player over the baseline; the ship rule uses the wider of the two 95% intervals.

## Speed

40 seeded positions, 2000 nodes each, single process, 10 interleaved rounds, CPU time. Hand-written: 36361 nodes/s (median); network: 23292 nodes/s. Ratio network/hand-written: median 0.6396, range 0.6357 to 0.6476 (wall-clock ratio median 0.6426). Load average (1 min) per round: [17.0, 16.7, 17.4, 18.5, 18.3, 18.7, 19.5, 19.5, 19.1, 18.3]; machine NOT idle. Re-measure on an idle machine before treating this as final.

## Comparisons (neural player first)

| Comparison | W/D/L | Score | Arena Elo [95%] | Paired Elo [95%] | Illegal/exc. |
|---|---|---|---|---|---|
| decide-n20000-m12791 | 147/20/89 | 61.3% | +80 [+39, +123] | +80 [+39, +124] | 0 |
| decide-n5000-m3198 | 154/19/83 | 63.9% | +99 [+58, +143] | +99 [+60, +141] | 0 |
| equal-depth-d4 | 136/23/97 | 57.6% | +53 [+13, +95] | +53 [+14, +94] | 0 |
| equal-nodes-n20000 | 159/26/71 | 67.2% | +124 [+83, +169] | +124 [+83, +170] | 0 |
| pessimistic-n20000-m10233 | 153/19/84 | 63.5% | +96 [+55, +140] | +96 [+53, +142] | 0 |

## How games went

| Comparison | Mean plies | Endings | Neural wins by | Neural losses by | Neural score as White / Black |
|---|---|---|---|---|---|
| decide-n20000-m12791 | 102.2 | {'checkmate': 236, 'fifty_moves': 6, 'ply_cap': 1, 'stalemate': 1, 'threefold_repetition': 12} | {'checkmate': 147} | {'checkmate': 89} | 0.590 / 0.637 |
| decide-n5000-m3198 | 93.3 | {'checkmate': 237, 'fifty_moves': 4, 'insufficient_material': 1, 'ply_cap': 3, 'threefold_repetition': 11} | {'checkmate': 154} | {'checkmate': 83} | 0.586 / 0.691 |
| equal-depth-d4 | 97.9 | {'checkmate': 233, 'fifty_moves': 2, 'insufficient_material': 1, 'ply_cap': 2, 'stalemate': 1, 'threefold_repetition': 17} | {'checkmate': 136} | {'checkmate': 97} | 0.574 / 0.578 |
| equal-nodes-n20000 | 102.8 | {'checkmate': 230, 'fifty_moves': 6, 'insufficient_material': 2, 'ply_cap': 4, 'threefold_repetition': 14} | {'checkmate': 159} | {'checkmate': 71} | 0.664 / 0.680 |
| pessimistic-n20000-m10233 | 98.8 | {'checkmate': 237, 'fifty_moves': 4, 'insufficient_material': 1, 'ply_cap': 4, 'stalemate': 1, 'threefold_repetition': 9} | {'checkmate': 153} | {'checkmate': 84} | 0.594 / 0.676 |

## Commits measured

Network: `511dc1b534d964a9c2bda41273267f7f99cd1b99` (tip of the network branch, pull request #36).
Engine: `201b513e0c9fd78b8f21324f1ab7b6e23fa21634` (tip of the engine branch, pull request #23, at the time of the run; later review fixes to the engine branch are not included). All comparisons use this one engine version.

## Evaluation range versus mate scores

The engine's mate constant is 30000 and a score counts as a forced mate above 30000 - 128 = 29872. The network's output cannot exceed about +-20000 even in theory, and the largest absolute evaluation seen on any position of the 1280 games played here (the position after every move, about 125,000 positions; search-leaf positions were not logged) was 5288 cp. So the network cannot collide with the mate threshold, and no clamp was used.

## Qualitative look

Every neural win and every neural loss was a checkmate; draws are a small share (about 8% of games) and come from repetition, the fifty-move rule or the ply cap. Games last about 93 to 103 plies on average. The neural player scores about as well or better as Black than as White (equal nodes: 0.664 as White, 0.680 as Black). At N = 20000 neural losses are longer than neural wins (113 against 90 plies on average), i.e. when it loses, it usually loses a long game. Individual lost games were not inspected move by move, so a tempo artefact (the network gives the side to move a larger bonus than its pull request states) was not looked for beyond these statistics.

## Sanity checks

Both players finished 8 games with no illegal move or exception, the same 8-game match played twice gave identical games, the neural player won 40 of 40 against `greedy` and 40 of 40 against `random` (2000 nodes per move), and the two players chose different moves in 18 of 40 test positions.

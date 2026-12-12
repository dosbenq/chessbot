# Selective search (null-move pruning + late-move reductions), issue #49

Elo values are relative to each match only, not absolute ratings. Equal node budgets, 256 games, full opening pool, both colours. A = first player.

| comparison | nodes | A W/D/L | score | arena 95% | paired 95% | ship-rule interval | illegal / exceptions |
|---|---|---|---|---|---|---|---|
| deciding: selective vs full | 20000 | 136/48/72 | 0.625 | +89 [+50, +129] | +89 [+53, +126] | [+50, +129] (arena) | 0 / 0 |
| early: selective vs full | 5000 | 129/31/96 | 0.565 | +45 [+5, +86] | +45 [+20, +71] | [+5, +86] (arena) | 0 / 0 |

Ship rule: {"deciding_interval_entirely_above_zero": true, "early_result_does_not_contradict": true, "verdict": "ship"}

Depth reached at 20000 nodes (mean over 12 positions): full 4.08, selective 5.33.

Speed (nodes per second, single process, median of 3): full 31019, selective 30870, null-only 31333, lmr-only 29839; selective/full = 0.995.

Tactical safety (selective misses a mate full-width finds at the same nominal depth, depths 4 and up): 0 of 440 (0.0).

| mate in | depth | positions | full finds | selective finds | selective misses | miss rate |
|---|---|---|---|---|---|---|
| 1 | 4 | 40 | 40 | 40 | 0 | 0.0 |
| 1 | 5 | 40 | 40 | 40 | 0 | 0.0 |
| 2 | 4 | 100 | 100 | 100 | 0 | 0.0 |
| 2 | 5 | 100 | 100 | 100 | 0 | 0.0 |
| 2 | 6 | 100 | 100 | 100 | 0 | 0.0 |
| 3 | 5 | 50 | 50 | 50 | 0 | 0.0 |
| 3 | 6 | 50 | 50 | 50 | 0 | 0.0 |

Opening pairs whose score changed against the run before the stalemate fix (A = first player):

- deciding: 0 of 128 changed; A better in 0, worse in 0.
- early: 0 of 128 changed; A better in 0, worse in 0.

Notes (what is and is not known):
- Ablation: no ablation number is claimed on the final code. The reviewer measured null-move-only against full at 20,000 nodes as +63 [+25, +103] on the code before the stalemate fix (https://github.com/dosbenq/chessbot/pull/51#issuecomment-7653588641). Which technique carries the gain is not established here.
- Depth, speed, sanity and the 0-of-440 tactical figure below were measured on the code before the stalemate fix; the fix only moves one move generation ahead of the null-move attempt.
- Tactical safety, as measured by the reviewer on proven mates: selective misses 3 of 47 mate-in-3 searches at equal nominal depth (late-move reductions), and a mate in 4 at depths 6 and 7; none turned a win into a non-win, and at 20,000 nodes both modes found them. The 0 of 440 came from an easy position set and measures little.

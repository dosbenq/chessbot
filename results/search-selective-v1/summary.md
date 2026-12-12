# Selective search (null-move pruning + late-move reductions), issue #49

Elo values are relative to each match only, not absolute ratings. Equal node budgets, 256 games, full opening pool, both colours. A = first player.

| comparison | nodes | A W/D/L | score | arena 95% | paired 95% | ship-rule interval | illegal / exceptions |
|---|---|---|---|---|---|---|---|
| deciding: selective vs full | 20000 | 136/48/72 | 0.625 | +89 [+50, +129] | +89 [+53, +126] | [+50, +129] (arena) | 0 / 0 |
| early: selective vs full | 5000 | 129/31/96 | 0.565 | +45 [+5, +86] | +45 [+20, +71] | [+5, +86] (arena) | 0 / 0 |
| ablation-null: null-only vs full | 5000 | 106/40/110 | 0.492 | -5 [-45, +34] | -5 [-27, +16] | [-45, +34] (arena) | 0 / 0 |
| ablation-lmr: lmr-only vs full | 5000 | 123/36/97 | 0.551 | +35 [-4, +76] | +35 [+11, +60] | [-4, +76] (arena) | 0 / 0 |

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

# Mop-up evaluation experiment (issue #43)

Verdict: **no measurable change (do not ship)** (interval includes zero and the second clause is not met (point estimate negative or conversion not clearly better)).

## 20000 nodes per move: mopup-n20000 vs classic-n20000 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% |
|---|---|---|---|---|---|---|---|
| 101 | 53 | 102 | 0.498 | -1.4 | [-39.4, +36.7] | -1.4 | [-4.0, +1.3] |

Terminations: {'checkmate': 203, 'fifty_moves': 9, 'threefold_repetition': 28, 'insufficient_material': 16}

Reach of the term: {'games_where_term_was_active_at_some_ply': 111, 'opening_pairs_with_different_move_lists': 60, 'opening_pairs_where_a_scored_other_than_1_of_2': 1}

Draws (fifty-move, repetition, ply cap) with one side >= 500 cp ahead at the end, by the side ahead:

| leader | fifty-move | repetition | ply cap | total | of which >= 800 | term active at the end |
|---|---|---|---|---|---|---|
| mopup-n20000 | 0 | 0 | 0 | 0 | 0 | 0 |
| classic-n20000 | 0 | 0 | 0 | 0 | 0 | 0 |

## 5000 nodes per move: mopup-n5000 vs classic-n5000 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% |
|---|---|---|---|---|---|---|---|
| 109 | 38 | 109 | 0.5 | +0.0 | [-39.4, +39.4] | +0.0 | [+0.0, +0.0] |

Terminations: {'fifty_moves': 10, 'insufficient_material': 14, 'checkmate': 218, 'threefold_repetition': 12, 'ply_cap': 2}

Reach of the term: {'games_where_term_was_active_at_some_ply': 100, 'opening_pairs_with_different_move_lists': 58, 'opening_pairs_where_a_scored_other_than_1_of_2': 0}

Draws (fifty-move, repetition, ply cap) with one side >= 500 cp ahead at the end, by the side ahead:

| leader | fifty-move | repetition | ply cap | total | of which >= 800 | term active at the end |
|---|---|---|---|---|---|---|
| mopup-n5000 | 1 | 0 | 0 | 1 | 0 | 0 |
| classic-n5000 | 1 | 0 | 0 | 1 | 0 | 0 |

## Endgame conversion (strong side mates within the fifty-move rule)

| endgame | depth | defender | evaluation | mated | mean half-moves | failures |
|---|---|---|---|---|---|---|
| KQ vs K | 2 | edge | classic | 7/24 | 39.9 | {'fifty_moves': 17} |
| KQ vs K | 2 | edge | mopup | 24/24 | 21.9 | {} |
| KQ vs K | 2 | random | classic | 13/24 | 51.8 | {'fifty_moves': 11} |
| KQ vs K | 2 | random | mopup | 24/24 | 19.5 | {} |
| KQ vs K | 3 | edge | classic | 24/24 | 18.8 | {} |
| KQ vs K | 3 | edge | mopup | 24/24 | 13.3 | {} |
| KQ vs K | 3 | random | classic | 24/24 | 15.3 | {} |
| KQ vs K | 3 | random | mopup | 24/24 | 12.4 | {} |
| KR vs K | 2 | edge | classic | 2/24 | 3 | {'fifty_moves': 22} |
| KR vs K | 2 | edge | mopup | 24/24 | 37.2 | {} |
| KR vs K | 2 | random | classic | 9/24 | 45.2 | {'fifty_moves': 15} |
| KR vs K | 2 | random | mopup | 24/24 | 21.2 | {} |
| KR vs K | 3 | edge | classic | 24/24 | 34.7 | {} |
| KR vs K | 3 | edge | mopup | 24/24 | 19.8 | {} |
| KR vs K | 3 | random | classic | 23/24 | 25.8 | {'fifty_moves': 1} |
| KR vs K | 3 | random | mopup | 24/24 | 13.3 | {} |

## Speed

```
{
 "positions": 1500,
 "positions_with_active_term": 0,
 "microseconds_per_call_best_of_repeats": {
  "classic": 5.63,
  "mopup": 5.57
 },
 "evaluation_overhead_percent": -1.2,
 "search_nodes_per_second_mixed_positions": {
  "classic": 47570,
  "mopup": 47043,
  "mopup_vs_classic_percent": -1.1
 },
 "search_nodes_per_second_won_endgames": {
  "classic": 60401,
  "mopup": 54110,
  "mopup_vs_classic_percent": -10.4
 }
}
```

## Provenance

```
{
 "term_frozen_at_commit": "81f042f",
 "commands": [
  "uv run python scripts/run_mopup_experiment.py match --nodes 5000 --games 256 --workers 3 --scratch DIR",
  "uv run python scripts/run_mopup_experiment.py match --nodes 20000 --games 256 --workers 3 --scratch DIR",
  "uv run python scripts/run_mopup_experiment.py conversion --out DIR/conversion.json",
  "uv run python scripts/run_mopup_experiment.py speed --out DIR/speed.json",
  "uv run python scripts/run_mopup_experiment.py summarize --scratch DIR --out results/mop-up-v1"
 ],
 "openings": "all 128 lines of the pool, each with both colours (opening seed 0)",
 "max_plies": 300,
 "conversion_positions": "24 seeded positions per row (seeds 1000..1023), strong side to move, odd seeds colour-flipped"
}
```


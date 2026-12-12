# Mop-up evaluation experiment (issue #43)

Verdict: **no measurable change (do not ship)** (interval includes zero and the second clause is not met (point estimate negative or conversion not clearly better)).

## 20000 nodes per move: mopup-n20000 vs classic-n20000 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% |
|---|---|---|---|---|---|---|---|
| 101 | 53 | 102 | 0.498 | -1.4 | [-39.4, +36.7] | -1.4 | [-4.0, +1.3] |

Terminations: {'checkmate': 203, 'fifty_moves': 9, 'threefold_repetition': 28, 'insufficient_material': 16}

Reach of the term: {'games_where_term_was_active_at_some_ply': 111, 'opening_pairs_with_different_move_lists': 60, 'opening_pairs_where_a_scored_other_than_1_of_2': 1}

Opening pairs whose result changed: opening 94 favours classic.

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

Opening pairs whose result changed: none.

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

## Supplementary: equal depth (information only, declared after the first result)

Declared on the issue after the first result and run afterwards. The ship rule was not changed and the verdict of this pull request remains "no measurable change, does not ship". The classic evaluation stays the default.

| depth | W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions | pairs changed |
|---|---|---|---|---|---|---|---|---|---|---|
| 2 | 114 | 34 | 108 | 0.5117 | +8.1 | [-31.5, +48.0] | +8.1 | [+0.7, +15.6] | 0 | 8 (7 favour mop-up, 1 classic) |
| 3 | 103 | 51 | 102 | 0.502 | +1.4 | [-36.8, +39.6] | +1.4 | [-1.3, +4.0] | 0 | 1 (1 favour mop-up, 0 classic) |

Depth 2: terminations {'checkmate': 222, 'threefold_repetition': 18, 'insufficient_material': 5, 'fifty_moves': 9, 'stalemate': 2}; reach {'games_where_term_was_active_at_some_ply': 113, 'opening_pairs_with_different_move_lists': 72, 'opening_pairs_where_a_scored_other_than_1_of_2': 8}

| leader | fifty-move | repetition | ply cap | total >= 500 cp | of which >= 800 | term active at the end |
|---|---|---|---|---|---|---|
| mopup-d2 | 1 | 0 | 0 | 1 | 0 | 1 |
| classic-d2 | 5 | 0 | 0 | 5 | 5 | 5 |

Opening pairs whose result changed at depth 2 (White-perspective results; mop-up as White in the first game, classic as White in the second):

| opening | mop-up as White | classic as White | favours | term active |
|---|---|---|---|---|
| 10 | 1-0 checkmate (125 plies) | 1/2-1/2 insufficient_material (222 plies) | mopup | True |
| 15 | 1/2-1/2 fifty_moves (218 plies) | 0-1 checkmate (130 plies) | mopup | True |
| 43 | 1-0 checkmate (141 plies) | 1/2-1/2 fifty_moves (215 plies) | mopup | True |
| 46 | 1/2-1/2 fifty_moves (197 plies) | 1-0 checkmate (149 plies) | classic | True |
| 61 | 1-0 checkmate (131 plies) | 1/2-1/2 fifty_moves (288 plies) | mopup | True |
| 69 | 1/2-1/2 fifty_moves (191 plies) | 0-1 checkmate (94 plies) | mopup | True |
| 86 | 1-0 checkmate (169 plies) | 1/2-1/2 fifty_moves (243 plies) | mopup | True |
| 101 | 1/2-1/2 fifty_moves (250 plies) | 0-1 checkmate (154 plies) | mopup | True |

Depth 3: terminations {'checkmate': 205, 'threefold_repetition': 36, 'fifty_moves': 7, 'insufficient_material': 8}; reach {'games_where_term_was_active_at_some_ply': 96, 'opening_pairs_with_different_move_lists': 47, 'opening_pairs_where_a_scored_other_than_1_of_2': 1}

| leader | fifty-move | repetition | ply cap | total >= 500 cp | of which >= 800 | term active at the end |
|---|---|---|---|---|---|---|
| mopup-d3 | 0 | 0 | 0 | 0 | 0 | 0 |
| classic-d3 | 1 | 0 | 0 | 1 | 0 | 1 |

Opening pairs whose result changed at depth 3 (White-perspective results; mop-up as White in the first game, classic as White in the second):

| opening | mop-up as White | classic as White | favours | term active |
|---|---|---|---|---|
| 44 | 1/2-1/2 fifty_moves (243 plies) | 0-1 checkmate (162 plies) | mopup | True |

## Known limitations

- The conversion table (all 96 positions per depth-2 row set) used only two simple defenders: a seeded random one and one that maximises its king's distance from the edge. The result does not hold against every defender. The independent review of this pull request, with three other defenders including the engine itself defending at depth 2, found king and queen still 24/24 but king and rook 22/24 and 19/24 (pooled over five defenders: 86/240 before, 233/240 after), and king, bishop and knight at depth 3 going from 0/12 to 9/12 (figures from the reviewer, not measured by this script).
- At depth 2 one of the 8 changed opening pairs went to classic (opening 46: mop-up drew king and rook against king by the fifty-move rule where classic mated); 7 went to mop-up. At 20,000 nodes the single changed pair (opening 94) went against mop-up.
- Known defect, issue #53: the gate also opens for two knights and for same-coloured bishops against a bare king, which cannot force mate, and the bonus (80 to 224 cp) exceeds a pawn's value, so with minor pieces only the engine can give up its last pawn into a dead draw. The review lists five positions where classic wins and mop-up draws. The term is therefore not "never worse" and should not be made the default until #53 is resolved and re-measured. The term and its gate were not changed in this pull request, because that would invalidate every measurement here.
- No special handling of king, bishop and knight against king (corner choice).
- The gate needs the losing side pawnless with at most a rook of pieces, so it never fires when the loser keeps a pawn.

## Gate check against the baseline ladder's fifty-move draws (information only)

```
{
 "note": "fifty-move draws between two engine depths in a baseline ladder run; gate = loser pawnless with at most a rook of pieces, winner leads by at least a rook and owns at least a rook of pieces",
 "games": [
  {
   "depths_white_black": [
    1,
    2
   ],
   "plies": 254,
   "deeper_engine_lead_cp_at_end": 800,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  },
  {
   "depths_white_black": [
    1,
    2
   ],
   "plies": 232,
   "deeper_engine_lead_cp_at_end": 900,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  },
  {
   "depths_white_black": [
    2,
    1
   ],
   "plies": 241,
   "deeper_engine_lead_cp_at_end": 900,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  },
  {
   "depths_white_black": [
    1,
    2
   ],
   "plies": 234,
   "deeper_engine_lead_cp_at_end": 1200,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  },
  {
   "depths_white_black": [
    2,
    1
   ],
   "plies": 255,
   "deeper_engine_lead_cp_at_end": 900,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  },
  {
   "depths_white_black": [
    2,
    3
   ],
   "plies": 234,
   "deeper_engine_lead_cp_at_end": 0,
   "gate_open_in_final_position": false,
   "gate_open_plies_of_last_100": 0,
   "weak_side_pawns_at_end": 5,
   "weak_side_piece_cp_at_end": 600
  },
  {
   "depths_white_black": [
    2,
    3
   ],
   "plies": 237,
   "deeper_engine_lead_cp_at_end": -900,
   "gate_open_in_final_position": true,
   "gate_open_plies_of_last_100": 100,
   "weak_side_pawns_at_end": 0,
   "weak_side_piece_cp_at_end": 0
  }
 ],
 "games_with_gate_open_at_end": 6,
 "games_with_gate_open_in_any_of_last_100": 6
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


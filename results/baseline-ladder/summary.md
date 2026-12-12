# Ladder summary

Ratings are relative to this ladder only; anchor `engine:depth=1` = 0. They are not Lichess or FIDE ratings.
100 games per pair, 1000 games in total, ply cap 300. Intervals are 95%: about 100 games between two players gives roughly +-70 Elo, and the width shrinks only with the square root of the game count.

| Player | Rating | 95% interval | Score | W/D/L | Games | Illegal moves | Exceptions |
|---|---|---|---|---|---|---|---|
| random | < -800 | n/a | 4.9% | 0/39/361 | 400 | 0 | 0 |
| greedy | < -800 | n/a | 20.1% | 61/39/300 | 400 | 0 | 0 |
| engine:depth=1 | +0 | anchor | 53.5% | 205/18/177 | 400 | 0 | 0 |
| engine:depth=2 | +342 | [+244, +439] | 74.8% | 288/22/90 | 400 | 0 | 0 |
| engine:depth=3 | +701 | [+571, +830] | 96.8% | 382/10/8 | 400 | 0 | 0 |

## Head to head (Elo of first over second)

| Pair | Elo | 95% interval | W/D/L |
|---|---|---|---|
| random vs greedy | -246 | [-307, -196] | 0/39/61 |
| random vs engine:depth=1 | < -570 | [-800, -570] | 0/0/100 |
| random vs engine:depth=2 | < -570 | [-800, -570] | 0/0/100 |
| random vs engine:depth=3 | < -570 | [-800, -570] | 0/0/100 |
| greedy vs engine:depth=1 | < -570 | [-800, -570] | 0/0/100 |
| greedy vs engine:depth=2 | < -570 | [-800, -570] | 0/0/100 |
| greedy vs engine:depth=3 | < -570 | [-800, -570] | 0/0/100 |
| engine:depth=1 vs engine:depth=2 | -372 | [-488, -297] | 3/15/82 |
| engine:depth=1 vs engine:depth=3 | -576 | [-800, -450] | 2/3/95 |
| engine:depth=2 vs engine:depth=3 | -392 | [-542, -304] | 6/7/87 |

## How games ended

- checkmate: 936
- fifty_moves: 7
- insufficient_material: 3
- ply_cap: 1
- threefold_repetition: 53

A `>` or `<` marks a bound, not a measurement. For head-to-head rows the number is the 95% limit (a 100%/0% score cannot give more). For a ladder rating it means the player has no finite rating relative to the anchor (it swept, or was swept by, the anchor's group); the number is only a capped stand-in and there is no interval.

# chessbot

A chess engine built in stages, where every change is judged by one number:
**Elo, measured in matches.**

The project is also an experiment in running software like a product team with
AI agents. Humans write the issues and decide what ships. Agents solve the
issues and review each other's pull requests. See [AGENTS.md](AGENTS.md).

## Roadmap

| Milestone | Goal | How we know it worked |
|---|---|---|
| 1. Classical baseline | Alpha-beta search with a hand-written evaluation, plus an arena that measures Elo | A reproducible Elo ladder: random mover, greedy player, engine at several depths |
| 2. Learned evaluation | Train a neural network to evaluate positions and plug it into the search | The neural version beats the baseline by a margin whose 95% interval excludes zero |
| 3. Public rating | Calibrate against rated opponents and run as a Lichess bot | A public rating anyone can check |

## Results

First official ladder of the classical baseline engine (milestone 1). Run on 2026-12-12 with the engine at
branch commit `540198a` on top of `main` at `633ada5`. The engine was measured before its squash-merge; the
merged commit has a different hash but identical code.

Every pair played 100 games (50 opening lines, each played with both colours), 1,000 games in total, with fixed
search depths and no clock. There were zero illegal moves and zero exceptions. Games ended by checkmate 936,
threefold repetition 53, fifty-move rule 7, insufficient material 3, ply cap 1, stalemate 0.

**Ladder** (the depth-1 engine = 0; 95% intervals)

| Player | Rating | 95% interval | Win / draw / loss (400 games) |
|---|---|---|---|
| `engine:depth=3` | +701 | [+571, +830] | 382 / 10 / 8 |
| `engine:depth=2` | +342 | [+244, +439] | 288 / 22 / 90 |
| `engine:depth=1` | 0 | anchor | 205 / 18 / 177 |
| `greedy` | < -800 | bound only | 61 / 39 / 300 |
| `random` | < -800 | bound only | 0 / 39 / 361 |

Every engine depth won all 100 games against each of `random` and `greedy`, so those two have no measurable
rating relative to the engines. The table shows a bound, not a measurement, and they cannot be ranked against
each other from this table. Their order comes from their own match below.

**Head to head** (Elo of the first player over the second; a sweep or near-sweep gives only a bound)

| Match | W / D / L of first | Elo | 95% interval |
|---|---|---|---|
| `random` vs `greedy` | 0 / 39 / 61 | -246 | [-307, -196] |
| `engine:depth=1` vs `engine:depth=2` | 3 / 15 / 82 | -372 | [-488, -297] |
| `engine:depth=2` vs `engine:depth=3` | 6 / 7 / 87 | -392 | [-542, -304] |
| `engine:depth=1` vs `engine:depth=3` | 2 / 3 / 95 | < -450 | bound |

The order random < greedy < depth 1 < depth 2 < depth 3 follows from these intervals, none of which includes zero.

**Command**

```bash
uv run python scripts/run_ladder.py --players random greedy engine:depth=1 engine:depth=2 engine:depth=3 \
    --games-per-pair 100 --workers 3 --anchor engine:depth=1 --out results/baseline-ladder
```

The summary is in [`results/baseline-ladder/`](results/baseline-ladder/); the game records are not committed. The
result does not depend on the worker count.

**Read this carefully**

- Ratings are relative to this ladder only. They are not comparable with any human or engine rating list.
- The intervals treat the two colour-reversed games from one opening as independent, which makes them somewhat too
  narrow for deterministic players (tracked in #10 and #31).
- Bounds are bounds, not measured values.
- Weakness found: several games were drawn by the fifty-move rule with the deeper engine far ahead in material
  (tracked in #43).

## Running it

```bash
uv sync
uv run pytest -q
```

# Quiet mates after check evasions

The probe is a compile-time experiment in the classic C++ search. After an evasion
at the horizon it checks whether a legal non-capture delivers immediate mate.
It charges each child it examines to the search budget. It never extends the
probe into a second ply. Search code is at `4a7654b` and the base is `2f42415`.

## Decision

Keep the existing search. The [equal-node sequential screen](screen.json)
stopped with `no gain` after 78 colour-reversed pairs (52 wins, 24 draws,
80 losses, no forfeits). The observed difference was **−63.0 relative Elo**
with a 95% confidence sequence of [−282.2, +8.3]. The upper bound excludes
the target gain of 10 Elo while still including zero.

The [time-adjusted comparison](time-adjusted.json)
scored 71 wins, 37 draws and 92 losses for the probe over 100 fresh opening
pairs (44.75%, paired 95% interval 38.80–50.70%, zero forfeits). This gives
**−36.6 relative Elo [−79.2, +4.9]**. The interval includes zero, so there is
no measurable change. The positive lower bound required by #88 was missed.
Keep the original position as a tactical diagnostic for #7.

## Reproduce the builds and equal-node screen

Run from the repository root. Both players use selective search. The seeds
were recorded in [PR #105](https://github.com/dosbenq/chessbot/pull/105)
before play. Both colour orders use the same opening, with a 300-ply cap.

```sh
sh core/build.sh ../classic88
CORE_EXTRA_FLAGS=-DCORE_QUIET_MATE sh core/build.sh ../quiet88
uv run pytest -q tests/test_core_quiet_mate.py
uv run python scripts/run_test.py --a 'uci:../quiet88@Selective=true' \
  --b 'uci:../classic88@Selective=true' --nodes 20000 --elo0 0 --elo1 10 \
  --seed 880013 --workers 2 --max-pairs 256 --log ../gate88.jsonl
```

## Tactical diagnostics

[Positions](positions.json) were generated independently of the engine output.
The 16 attacking positions have a checking move that forces mate in two with
a quiet finish. The other 16 sparse positions have a queen check that allows
the defender to capture the queen and no forced mate within two. Both groups
are synthetic positions validated with python-chess. The 32 middlegames are
legacy openings (seed 880015) followed by twelve random legal plies.
These diagnostic positions do not establish a game-winning rate.

For each FEN, send `setoption name Selective value true`, `position fen <FEN>`
and one of `go depth 1`, `go nodes 5000`, `go nodes 20000`. Repeat the
position before each search. Credit any first move that forces mate within two,
checking every legal reply and looking for a legal checkmate after each reply.

| Limit | Forced mates missed, off / on | Losing queen checks chosen, off / on | Mean completed middlegame depth, off / on |
|---|---:|---:|---:|
| Depth 1 | 14 / 0 | 0 / 0 | 1.00 / 1.00 |
| 5,000 nodes | 0 / 0 | 0 / 0 | 2.75 / 2.50 |
| 20,000 nodes | 0 / 0 | 0 / 0 | 4.31 / 4.06 |

No false mate-in-one or mate-in-two scores occurred among the 16 queen traps.
At 5,000 nodes in the original #88 position the baseline takes the rook and
allows forced mate. The probe chooses Bb5+. At 20,000 nodes both choose Bb5+
and the probe completes one fewer ply. See [diagnostics](diagnostics.json).

The base and the default build matched on best move, UCI score, completed
depth and node count on all 390 searches (64 FENs plus the position in #88,
three limits, selective on and off). This comparison uses UCI mate scores
in moves. The targeted tests also check the fifty-move boundary.

## Time adjustment

The speed command from [PR #96](https://github.com/dosbenq/chessbot/pull/96)
was run from its separate checkout with the same two binaries.

```sh
uv run python scripts/run_calibration.py speed \
  'uci:../classic88@nodes=100000@Selective=true' \
  'uci:../quiet88@nodes=100000@Selective=true' \
  --positions 12 --rounds 10 --seed 880016 --out ../time.json
```

Ten [interleaved rounds](throughput.json) gave median throughput of 1.271 million
nodes/s off and 1.188 million on. The median within-round ratio was 0.9321
(range 0.843–0.995, load average 23.64–27.22 on 10 logical CPUs).
The second match therefore allocates 18,642 nodes to the probe and 20,000 to
the reference. This approximates equal thinking time under varying load.
The budgets remain fixed throughout play.

## Reproduce the time-adjusted match

The shared sequential runner requires the same node budget on both sides
(see #100). The second check uses the arena's ordinary fixed-sample game
runner. From the repository root, save the following as `../confirm88.py`
and run `PYTHONPATH=. uv run python ../confirm88.py`. Exclude the entire
screen prefix even if that screen stops early. The interval uses the sample
standard deviation of the 100 pair scores and 99 degrees of freedom.

```python
from math import log10
from statistics import mean, stdev

from chessbot.arena.match import _pair_tasks, run_games, tally
from chessbot.arena.openings_large import get_openings, select_openings
from chessbot.arena.spec import build_player


def elo(score):
    return 400 * log10(score / (1 - score)) if 0 < score < 1 else None


if __name__ == "__main__":
    excluded = set(select_openings(256, 880013))
    order = select_openings(len(get_openings()), 880014)
    openings = [line for line in order if line not in excluded][:100]
    a = "uci:../quiet88@Selective=true@nodes=18642"
    b = "uci:../classic88@Selective=true@nodes=20000"
    name = build_player(a).name
    games = run_games(_pair_tasks(a, b, openings, 300), workers=3)
    assert len(games) == 200 and all(g.offender is None for g in games)
    scores = [(x.score_for(name) + y.score_for(name)) / 2
              for x, y in zip(games[::2], games[1::2], strict=True)]
    p = mean(scores)
    margin = 1.984217 * stdev(scores) / 10
    print(tally(games, name), p, elo(p), elo(p - margin), elo(p + margin))
```

# Quiet mates after check evasions

The probe is a compile-time experiment in the classic C++ search. After an evasion
at the horizon it checks whether a legal non-capture delivers immediate mate.
It charges each child it examines to the search budget. It never extends the
probe into a second ply. Search code is at `4a7654b` and the base is `2f42415`.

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

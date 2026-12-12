# Opening positions for engine screening

`openings.txt` contains 5,120 lines of UCI moves from the standard initial
position. Replay the whole line to preserve the opening history. The data covers
all depths from 6 to 12 plies, 31 first-move and reply combinations, and 74
four-ply prefixes. The final positions contain 2,998 distinct pawn placements.

## Rebuild

From the repository root with Python 3.12 and the locked dependencies installed,
run the generator with the committed seed.

```sh
uv run python scripts/build_openings.py --seed 58
```

The procedural generator uses the existing arena lines in
`chessbot/arena/openings.py` as seeds. It cycles through their four-ply prefixes
in a seeded shuffled order, giving each about the same number of positions,
even when it has fewer source lines than other prefixes. On each attempt it
draws a target depth uniformly from 6 to 12 plies and chooses a shorter opening
prefix of 4 to 8 plies from the corresponding group. It plays legal, weighted
random continuations that favor placing pawns in the center, developing minor
pieces, castling, and taking exchanges that break even or win material. It
checks final position identity using the first four fields of the FEN, with
en passant included only when legal. It rejects positions already present in
the legacy pool or in the generated set.

## Balance filter

The generator discards terminal positions and positions with the side to move
in check. The material difference must be at most 100 centipawns, using piece
values of 100, 320, 330, 500 and 900. A second score adds points for minor
piece home squares vacated (12 each), pawns in the four central squares (12
each), central squares attacked (6 each), and a king on a castling destination
(18). This score must also be within 100 centipawns of equality. The generator
recalculates both scores with the best immediate material gain for the side to
move, considering only legal captures and optional recaptures on the same
square. Both thresholds still apply after that adjustment.

This static screen measures material, development, and exchanges on a single
square. During the local build, the generator computes these scores and
python-chess handles legality.

## Running a screen

```sh
uv run python scripts/run_test.py --a greedy --b random --nodes 5000 --elo0 0 --elo1 20 --seed 1234 --workers 2
```

A and B are arena player specs. Use `engine` or `uci:<command>` for the
shared node budget. Both players must give deterministic results for each
opening and colour. The runner uses the same opening ID to seed a random
player regardless of sampling order. External engine versions and configuration
must also be held fixed. The runner can only enforce the requested UCI limits.

The hypotheses concern A's relative Elo against B on this pool. For a
0 versus 20 screen, “gain” rejects a mean at or below 0 Elo. “No gain”
rejects a mean at or above 20 Elo. A result between the hypotheses can go
either way. “Inconclusive” means neither boundary was reached at the pair
limit. Each directional error defaults to 2.5%. The reported two-sided 95%
confidence sequence remains valid at the stopping pair under uniform random
sampling without replacement. It is specific to the pool. The point estimate
may be biased by early stopping. `--seed` is required and sets the order in which openings are played. Choose a
fresh seed for each experiment, before running, and never re-roll it after
seeing a result: re-using one seed, or re-rolling until a result looks good,
breaks the error guarantee. The seed is recorded in every `experiments.jsonl`
line.

The runner waits for both games of an opening before deciding whether to
start the next pair. Up to two workers are useful. `experiments.jsonl` records
each completed screen, including negative and inconclusive results. Its
digest covers the ordered moves, opening IDs, results and termination reasons.
Use a clean checkout for recorded experiments. For scratch runs, use
`--log` to select a temporary JSONL file. Keep the default log under version
control alongside the data and append new runs without rewriting history.

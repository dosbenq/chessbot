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

## Unequal budgets, fixed length, fresh openings

All three options are off by default. Without them the runner writes the same
output, the same log row and the same game digest as before.

```sh
# an equal-time match between players of different speed: each gets its own node budget
uv run python scripts/run_test.py --a "uci:ENGINE@EvalFile=NET" --b "uci:ENGINE" \
    --nodes-a 3759 --nodes-b 20000 --elo0 0 --elo1 20 --seed 1234 --workers 2

# exactly 200 opening pairs, no early stop
uv run python scripts/run_test.py --a engine --b greedy --nodes 5000 --fixed-pairs 200 --seed 77

# a confirmation on openings that earlier runs did not play (repeat --exclude-log for several logs)
uv run python scripts/run_test.py --a engine --b greedy --nodes 5000 --fixed-pairs 200 --seed 78 \
    --exclude-log chessbot/arena/data/experiments.jsonl
```

**Budgets.** `--nodes` is the budget of both players. `--nodes-a` and `--nodes-b`
set one side (the other falls back to `--nodes`; without `--nodes` give both). A
spec whose own `@nodes=`, `@depth=` or `:nodes=` does not match its player's
budget is refused. A row that used these flags records `nodes_a` and `nodes_b`;
`nodes` is kept only when the two are equal. Using `--nodes-a` and `--nodes-b` always writes
the extended row and the extra `Nodes A .., B ..` output line, even with equal values;
the games and digest are the same as with `--nodes`.

**Fixed length.** `--fixed-pairs N` plays N opening pairs and never stops early.
It rejects `--elo0`, `--elo1`, `--alpha`, `--beta` and `--max-pairs`: there is no
hypothesis test. It reports wins, draws, losses, the Elo estimate (A minus B,
from the mean pair score) and the 95% interval over opening pairs, taken from
`SequentialTest.interval()` of `chessbot/arena/sequential.py` after N pairs,
the same code the screening test uses. That interval is a confidence sequence, so
it is valid at any stopping time and therefore at N, and it is wider than a
fixed-sample interval would be. The test object's bets are tuned to fixed
internal hypotheses (0 and 20 Elo, not recorded as hypotheses); this affects the
width, not the validity. Exactly: `SequentialTest(0.0, 20.0, sys.float_info.min,
sys.float_info.min, N, pool_size)`, each pair's score fed to `update()`, then
`.interval()` at its default 95%. That object cannot be fed after it stops, which a
sweep (all pairs won or all lost) does after 1,020 pairs, so `--fixed-pairs` above
that is refused before any game is played (file #121 tracks a proper entry point in
`sequential.py`). Rows have `mode` `"fixed"`, `verdict` `"fixed"` and
null `elo0`, `elo1`, `alpha`, `beta`.

**Fresh openings.** `--exclude-log FILE` (repeatable) removes from the seeded
order every opening that the runs in FILE played, then takes the first N (or the
first `--max-pairs`) of what is left. The remaining pool is the population of the
test. The Elo estimate and interval therefore describe the openings that are left.
The runner stops with an error if a file cannot be read, is empty, has a
line that is not a run record, or has a row from which the openings cannot be
told, or if too few openings are left.

What a row must contain for its openings to be known, either:

- `opening_ids`: a list of indices into `openings.txt` (0 to 5119), the
  openings played, in order. Rows written with `--nodes-a`, `--nodes-b`,
  `--fixed-pairs` or `--exclude-log` have it; or
- `seed`, `pairs` and `population` (integers, `population` equal to the 5,120 of
  this pool). Every row written before this option existed has these and no
  `opening_ids`. They are rebuilt exactly, because those runs played the first
  `pairs` openings of the order that `seed` gives over the whole pool. A row
  with exclusions always has `opening_ids`, so the rebuild is only used for runs
  that had no exclusion.

The games of a run with an excluded set are not comparable with a run on the
full order by seed alone; compare by the recorded `opening_ids`.

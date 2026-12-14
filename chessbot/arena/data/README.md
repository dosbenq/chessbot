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

**Fixed length.** `--fixed-pairs N` plays N opening pairs and never stops early. N may be
anything from 1 to the number of openings left after `--exclude-log` (5,120 without it, the
whole pool: a census); a larger N is refused before any game is played. It rejects `--elo0`,
`--elo1`, `--alpha`, `--beta` and `--max-pairs`: there is no hypothesis test. It reports
wins, draws, losses, the Elo estimate (A minus B, from the mean pair score) and two 95%
intervals, both over opening pairs (the two colour-reversed games of one opening are one
observation):

- `fixed_sample_pair_interval_95`, from `paired_elo_difference` in
  `chessbot/arena/elo.py`. **Quote this one for a `--fixed-pairs` run**: the length was
  declared before play, which is what it assumes. In simulation it covers the true value
  about 94 to 96% of the time.
- `anytime_valid_interval_95`, from `fixed_pair_interval` in
  `chessbot/arena/sequential.py`. It stays valid however early a test stops, which a run
  of declared length does not need, so at one fixed length it is about 1.5 times wider and
  covers more than 95% (about 99.8% in simulation). Quote it only when the length could have
  been chosen after seeing results. It is also stored under `confidence_sequence_95`, the
  key that always held it, so older readers still work. Its bets use 0 and 20 Elo as
  tuning settings, not as hypotheses; that changes the width, not the validity.

A sweep (every pair won, or every pair lost) leaves the unmeasured end open: the interval
has one number and `null` (`+inf` or `-inf` in the text), and the estimate is `null`.
Sequential screens report only the anytime-valid interval (`confidence_sequence_95`) and
never the fixed-sample one, because their length is not fixed in advance. Every row also
has `pair_scores`: A's mean score on each opening pair played (the two colour-reversed games
averaged), in play order and aligned with `opening_ids` (for a row without that key, with the
first `pairs` openings of the seeded order), so either interval can be recomputed from the
log. Rows written before this key existed simply lack it. Rows have `mode`
`"fixed"`, `verdict` `"fixed"` and null `elo0`, `elo1`, `alpha`, `beta`.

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

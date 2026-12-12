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
pieces off their home squares, pawns in the four central squares, control of
those squares, and a king on a castling destination. This score must also be
within 100 centipawns of equality. The generator recalculates both scores with
the best immediate material gain for the side to move, considering only legal
captures and optional recaptures on the same square. Both thresholds still
apply after that adjustment.

This static screen measures material, development, and exchanges on a single
square. During the local build, the generator computes these scores and
python-chess handles legality.

# Studio pieces (#349)

Our own piece set, modelled and rendered from code. Nothing is traced or copied; the output
depends only on these files and the tool versions below.

| File | What it does |
|---|---|
| `shapes.py` | The shapes: a profile for each turned piece (king, queen, rook, bishop, pawn) and the knight's side outline and features. Pure Python. |
| `render.py` | Builds the pieces in Blender (turned profiles; the knight as a signed-distance sculpture meshed with marching cubes), lights them from the top left and renders each with Cycles on a transparent background. |
| `build.py` | Adds a faint contour under the white pieces, scales the renders to 512 and 1024 px (WebP) and writes a flat SVG drawing of each shape for the thumbnails. |

```bash
# Renders at 2048 px: about 25 minutes for the twelve on 4 CPU cores, no GPU needed.
uv run --no-project --python 3.13 --with bpy==5.3.1 --with scikit-image \
    python scripts/pieces/render.py /tmp/studio-renders --size 2048 --samples 48
uv run --no-project --with pillow python scripts/pieces/build.py /tmp/studio-renders
```

`build.py` writes into `site/assets/pieces/studio/` (WebP quality 76) and prints the total size of each
resolution (the budget is 400 KB for the 12 pieces) and where the foot sits, which is
`--cb-piece-base` for the set in `site/css/board.css`. For a quick look at a change, render
at `--size 256 --samples 16` and `--only wN,bN`.

Cycles is seeded and OpenImageDenoise is deterministic on one machine, but different CPUs can
round differently, so a re-render may differ in the last bit of a pixel while looking the same.

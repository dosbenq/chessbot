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

## How crisp is Cburnett? (the default set)

Cburnett stays the default and is drawn from its SVG files. These scripts measure whether a
4K-class raster of the very same art would be sharper on screen; it is not, so none is shipped.

| File | What it does |
|---|---|
| `cburnett_masters.mjs` | Draws the 12 unchanged Cburnett SVGs at 4096 px (Chromium) on a transparent background. |
| `cburnett_raster.py` | Area-averages the masters to any size, as PNG and lossless WebP (512/1024/2048 px for the test, and the exact on-screen sizes as the ideal). |
| `crisp_bench.mjs` | Screenshots `board.html` at 390 and 1440 px, device pixel ratio 1, 2 and 3, once per way of drawing the pieces (SVG background, SVG with `geometricPrecision`, `<img>`, inline `<svg>`, raster `image-set`, the ideal), plus the knight lifted by finger or mouse. |
| `crisp_metrics.py` | Scores each against the ideal (mean error, edge contrast) and draws `site/pieces-shots/cburnett-crisp.png`. |

```bash
NODE_PATH="$(npm root -g)" node scripts/pieces/cburnett_masters.mjs /tmp/cb/masters
python3 scripts/pieces/cburnett_raster.py /tmp/cb/masters /tmp/cb/raster 512 1024 2048
python3 scripts/pieces/cburnett_raster.py /tmp/cb/masters /tmp/cb/refs 42 84 126 92 184 276 --png
NODE_PATH="$(npm root -g)" node scripts/pieces/crisp_bench.mjs /tmp/cb/masters /tmp/cb/raster /tmp/cb/refs /tmp/cb/out
python3 scripts/pieces/crisp_metrics.py /tmp/cb/refs /tmp/cb/out site/pieces-shots/cburnett-crisp.png
```

# How crisp is Cburnett? (#349)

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

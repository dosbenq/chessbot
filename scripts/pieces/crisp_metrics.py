"""Score crisp_bench.mjs screenshots against the ideal picture (#349).

    python3 scripts/pieces/crisp_metrics.py <refs dir> <bench out dir> [<crop sheet .png>]

For every piece away from the coordinate labels, the ideal is the exact-size area-averaged
picture (<refs>/<code>-<n>.png) laid on the square's own colour at a whole device pixel. Each
variant's screenshot is matched to it at the best whole-pixel offset (within 2 px). Reported:
  err    mean absolute difference from the ideal, 0-255 (lower is truer);
  edge   edge contrast: mean gradient magnitude of the luminance, as a % of the ideal's
         (100 = as sharp as the ideal; less is softer);
  shift  how many pieces needed a non-zero offset to match (a sign of sub-pixel placement).
The lifted knight has no exact ideal (it is scaled by a fraction), so for it the table gives the
99th percentile of the luminance gradient: the steepness of its sharpest edges, higher is crisper.
With a third argument it also draws the crop sheet: the white knight on c3 at every layout and
device pixel ratio, each device pixel shown as a block.
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def lum(a: np.ndarray) -> np.ndarray:
    return a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722


def edge(a: np.ndarray) -> float:
    l = lum(a)
    gx = np.abs(np.diff(l, axis=1))[:-1, :]
    gy = np.abs(np.diff(l, axis=0))[:, :-1]
    return float(np.hypot(gx, gy).mean())


def main(refs: Path, out: Path):
    meta = json.loads((out / "meta.json").read_text())
    shots = {}
    rows: dict[tuple, dict] = {}
    lifts = {}
    for m in meta:
        layout, dpr, variant = m["layout"], m["dpr"], m["variant"]
        if m.get("lifted"):
            a = np.asarray(Image.open(out / m["file"]).convert("RGB"), dtype=np.float64)
            l = lum(a)
            g = np.hypot(np.abs(np.diff(l, axis=1))[:-1, :], np.abs(np.diff(l, axis=0))[:, :-1])
            lifts[(layout, dpr, variant)] = float(np.percentile(g, 99))
            continue
        img = shots.setdefault(m["file"], np.asarray(Image.open(out / m["file"]).convert("RGB"), dtype=np.float64))
        bx, by, bw = m["board"]
        sq = bw / 8
        n = m["picture"]
        errs, edges, ideal_edges, shifted = [], [], [], 0
        for i, (x, y, w) in enumerate(m["pieces"]):
            col, row = round((x - bx) / sq), round((y - by) / sq)
            if col == 0 or row == 7:
                continue
            code = m["codes"][i]
            px, py = (x + (sq - n / dpr) / 2) * dpr, (y + (sq - n / dpr) / 2) * dpr
            bg = img[int(round(y * dpr)) + 1, int(round(x * dpr)) + 1]
            ref = np.asarray(Image.open(refs / f"{code}-{n}.png").convert("RGBA"), dtype=np.float64)
            alpha = ref[..., 3:4] / 255
            ideal = ref[..., :3] * alpha + bg * (1 - alpha)
            best = None
            for dy in range(-2, 3):
                for dx in range(-2, 3):
                    X, Y = int(round(px)) + dx, int(round(py)) + dy
                    crop = img[Y:Y + n, X:X + n]
                    if crop.shape[:2] != (n, n):
                        continue
                    e = float(np.abs(crop - ideal).mean())
                    if best is None or e < best[0]:
                        best = (e, crop, dx, dy)
            errs.append(best[0])
            edges.append(edge(best[1]))
            ideal_edges.append(edge(ideal))
            shifted += (best[2], best[3]) != (0, 0)
        rows[(layout, dpr, variant)] = {
            "err": float(np.mean(errs)),
            "edge": 100 * float(np.sum(edges) / np.sum(ideal_edges)),
            "shift": f"{shifted}/{len(errs)}",
        }
    variants = list(dict.fromkeys(m["variant"] for m in meta if not m.get("lifted")))
    keys = sorted({(l, d) for l, d, _ in rows})
    print("| variant | " + " | ".join(f"{l} px {d}x err / edge" for l, d in keys) + " |")
    print("|---|" + "---|" * len(keys))
    for v in variants:
        cells = [f"{rows[(l, d, v)]['err']:.2f} / {rows[(l, d, v)]['edge']:.0f}%" for l, d in keys]
        print(f"| {v} | " + " | ".join(cells) + " |")
    for v in ("lift-before", "lift-after"):
        print(f"| {v} (edge p99) | " + " | ".join(f"{lifts[(l, d, v)]:.0f}" for l, d in keys) + " |")
    print()
    print("pieces matched at a non-zero offset:", {f"{l}-{d}x-{v}": r["shift"] for (l, d, v), r in rows.items() if not r["shift"].startswith("0/")})
    (out / "metrics.json").write_text(json.dumps({f"{l}-{d}x-{v}": r for (l, d, v), r in rows.items()}, indent=1))
    return meta, rows, lifts


COLUMNS = [
    ("before", "SVG before #349"),
    ("ref", "ideal (exact size)"),
    ("webp-set", "4K-class raster"),
    ("svg", "SVG shipped"),
    ("lift-before", "lifted, before"),
    ("lift-after", "lifted, shipped"),
]


def sheet(out: Path, meta: list, rows: dict, lifts: dict, path: Path) -> None:
    from PIL import ImageDraw

    cell, pad, top, left = 220, 14, 34, 120
    keys = sorted({(m["layout"], m["dpr"]) for m in meta})
    canvas = Image.new("RGB", (left + len(COLUMNS) * (cell + pad), top + len(keys) * (cell + pad + 22)), "white")
    draw = ImageDraw.Draw(canvas)
    for c, (_, title) in enumerate(COLUMNS):
        draw.text((left + c * (cell + pad), 10), title, fill="#222")
    for r, (layout, dpr) in enumerate(keys):
        y = top + r * (cell + pad + 22)
        draw.text((8, y + cell // 2 - 6), f"{layout} px, {dpr}x", fill="#222")
        for c, (variant, _) in enumerate(COLUMNS):
            m = next(m for m in meta if (m["layout"], m["dpr"], m["variant"]) == (layout, dpr, variant))
            img = Image.open(out / m["file"]).convert("RGB")
            if not m.get("lifted"):
                bx, by, bw = m["board"]
                sq = bw / 8
                x0, y0, s = round((bx + 2 * sq) * dpr), round((by + 5 * sq) * dpr), round(sq * dpr)
                img = img.crop((x0, y0, x0 + s, y0 + s))
                note = f"err {rows[(layout, dpr, variant)]['err']:.2f}, edge {rows[(layout, dpr, variant)]['edge']:.0f}%"
            else:
                note = f"edge p99 {lifts[(layout, dpr, variant)]:.0f}"
            canvas.paste(img.resize((cell, cell), Image.Resampling.NEAREST), (left + c * (cell + pad), y))
            draw.text((left + c * (cell + pad), y + cell + 4), note, fill="#555")
    canvas.save(path, optimize=True)


if __name__ == "__main__":
    meta, rows, lifts = main(Path(sys.argv[1]), Path(sys.argv[2]))
    if len(sys.argv) > 3:
        sheet(Path(sys.argv[2]), meta, rows, lifts, Path(sys.argv[3]))

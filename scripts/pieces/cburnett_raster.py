"""Scale the Cburnett masters (cburnett_masters.mjs) down to exact sizes (#349).

    python3 scripts/pieces/cburnett_raster.py <masters dir> <out dir> <size> [<size> ...] [--png] [--webp]

Each size is an area average (box filter) of the 4096 px master in premultiplied alpha, so an
edge pixel's value is the share of it the shape covers: the textbook antialiased edge, with no
ringing or extra blur. Writes <code>-<size>.png and/or .webp (lossless) and prints the totals.
"""

import sys
from pathlib import Path

from PIL import Image

CODES = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"]


def scaled(master: Image.Image, size: int) -> Image.Image:
    return master.convert("RGBa").resize((size, size), Image.Resampling.BOX).convert("RGBA")


def main(argv: list[str]) -> None:
    flags = {a for a in argv if a.startswith("--")}
    args = [a for a in argv if not a.startswith("--")]
    masters, out, sizes = Path(args[0]), Path(args[1]), [int(s) for s in args[2:]]
    fmts = [f for f in ("png", "webp") if f"--{f}" in flags] or ["png", "webp"]
    out.mkdir(parents=True, exist_ok=True)
    totals: dict[tuple[str, int], int] = {}
    for code in CODES:
        master = Image.open(masters / f"{code}.png").convert("RGBA")
        for size in sizes:
            im = scaled(master, size)
            for fmt in fmts:
                path = out / f"{code}-{size}.{fmt}"
                if fmt == "png":
                    im.save(path, optimize=True)
                else:
                    im.save(path, lossless=True, quality=100, method=6, exact=False)
                totals[(fmt, size)] = totals.get((fmt, size), 0) + path.stat().st_size
    for (fmt, size), n in sorted(totals.items()):
        print(f"{fmt} {size}px: {n} bytes for 12 pieces ({n / 1024:.0f} KB)")


if __name__ == "__main__":
    main(sys.argv[1:])

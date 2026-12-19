"""Make the files the site ships for the Studio pieces (#349) from the renders.

    python3 scripts/pieces/build.py RENDER_DIR [--out site/assets/pieces/studio]

Needs Pillow with WebP. For each of the twelve renders (render.py, RGBA, transparent):

* a faint dark contour is laid under the white pieces, so an ivory piece keeps its edge on
  the cream squares (the black pieces have their rim light for that);
* the picture is scaled down in premultiplied alpha (so edges do not darken) to 512 and
  1024 px and written as WebP: <code>-512.webp and <code>-1024.webp;
* <code>.svg, a flat vector drawing of the same shape, is written for the thumbnails
  (js/review/miniboard.js draws pieces as SVG images) and other places that want a vector.

It prints the sizes, and where the foot of the pieces sits (for --cb-piece-base in board.css).
"""

from __future__ import annotations

import argparse
import math
import os
import sys

from PIL import Image, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shapes  # noqa: E402

CODES = [c + p for c in 'wb' for p in 'KQRBNP']
SIZES = (512, 1024)
CONTOUR = {'w': ((58, 48, 36), 0.42, 0.0034)}   # colour, opacity, width as a share of the picture


def contour(img: Image.Image, colour, opacity, width) -> Image.Image:
    """``img`` with a soft dark edge of ``width`` (share of the side) laid underneath."""
    a = img.getchannel('A')
    px = max(1, round(width * img.width))
    grown = a.filter(ImageFilter.MaxFilter(2 * px + 1)).filter(ImageFilter.GaussianBlur(px * 0.6))
    grown = grown.point(lambda v: round(v * opacity))
    under = Image.new('RGBA', img.size, (*colour, 0))
    under.putalpha(grown)
    under.alpha_composite(img)
    return under


def shrink(img: Image.Image, size: int) -> Image.Image:
    return img.convert('RGBa').resize((size, size), Image.LANCZOS, reducing_gap=3.0).convert('RGBA')


# ------------------------------------------------------------------ vector drawings

ORTHO, FLOOR, GIRTH = 10.6, 0.06, 1.15   # the renderer's framing (render.py)
FILL = {
    'w': [('0', '#fffdf7'), ('0.45', '#efe8da'), ('1', '#bdb2a0')],
    'b': [('0', '#5a544e'), ('0.35', '#36312d'), ('1', '#141210')],
}
STROKE = {'w': '#4a4034', 'b': '#0b0a09'}
DETAIL = {'w': '#a39782', 'b': '#6d665e'}


def _xy(x, z):
    s = 100 / ORTHO
    return 50 + x * s * GIRTH, 100 * (1 - FLOOR) - z * s


def _path(points):
    pts = [_xy(x, z) for x, z in points]
    return 'M' + ' L'.join(f'{x:.2f} {y:.2f}' for x, y in pts) + ' Z'


def svg(code: str) -> str:
    colour, kind = code[0], code[1]
    grad = ''.join(f'<stop offset="{o}" stop-color="{c}"/>' for o, c in FILL[colour])
    head = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            f'<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="0.25">{grad}</linearGradient>')
    style = f'fill="url(#g)" stroke="{STROKE[colour]}" stroke-width="1.6" stroke-linejoin="round"'
    body, defs = [], ''
    if kind == 'N':
        base = shapes.mirror_profile(shapes.build(shapes.knight_base(), step=0.1))
        outline = shapes.build(shapes.knight_outline(), step=0.1, closed=True)
        body.append(f'<path d="{_path(outline)}" {style}/>')
        body.append(f'<path d="{_path(base)}" {style}/>')
        ex, ey, er = shapes.KNIGHT_EYE
        x, y = _xy(ex, ey)
        body.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{er * 100 / ORTHO:.2f}" fill="{STROKE[colour]}"/>')
        mane = ' L'.join('{:.2f} {:.2f}'.format(*_xy(px - 0.55, py - 0.1)) for px, py in shapes.KNIGHT_MANE[1:-1])
        body.append(f'<path d="M{mane}" fill="none" stroke="{DETAIL[colour]}" stroke-width="1.2" stroke-linecap="round"/>')
    else:
        prof = shapes.build(shapes.PROFILES[kind](), step=0.1)
        sil = _path(shapes.mirror_profile(prof))
        mask = ''
        if kind == 'R':
            n = shapes.ROOK_NOTCHES
            top = max(z for _, z in prof)
            cuts = []
            for x in (-1.40, 1.40):
                x0, y0 = _xy(x - n['width'] / 2, top + 0.2)
                x1, y1 = _xy(x + n['width'] / 2, top - n['depth'])
                cuts.append(f'<rect x="{x0:.2f}" y="{y0:.2f}" width="{x1 - x0:.2f}" height="{y1 - y0:.2f}"/>')
            mask = ''.join(cuts)
        if mask:
            defs = f'<mask id="m"><rect width="100" height="100" fill="#fff"/><g fill="#000">{mask}</g></mask>'
            body.append(f'<path d="{sil}" {style} mask="url(#m)"/>')
        else:
            body.append(f'<path d="{sil}" {style}/>')
        if kind == 'Q':
            c = shapes.QUEEN_CROWN
            for k in range(c['points']):
                a = 2 * math.pi * (k + 0.5) / c['points'] - math.pi / 2
                if math.sin(a) > 0.01:
                    continue
                x, y = _xy(c['ring'] * math.cos(a), c['top'] + c['ball'] * c['lift'])
                body.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{c["ball"] * 100 / ORTHO * 1.1:.2f}" {style}/>')
        if kind == 'K':
            cr = shapes.KING_CROSS
            w, z0, z1 = cr['post']
            w2, b0, b1 = cr['bar']
            pts = [(-w, z0), (-w, b0), (-w2, b0), (-w2, b1), (-w, b1), (-w, z1), (w, z1), (w, b1), (w2, b1), (w2, b0), (w, b0), (w, z0)]
            body.insert(0, f'<path d="{_path(pts)}" {style}/>')
        if kind == 'B':
            s = shapes.BISHOP_SLIT
            cx, cz = s['centre']
            a = math.radians(s['angle'])
            p0 = _xy(cx - 0.55 * math.cos(a), cz - 0.55 * math.sin(a))
            p1 = _xy(cx + 0.75 * math.cos(a), cz + 0.75 * math.sin(a))
            body.append(f'<path d="M{p0[0]:.2f} {p0[1]:.2f} L{p1[0]:.2f} {p1[1]:.2f}" stroke="{STROKE[colour]}" stroke-width="1.6" stroke-linecap="round"/>')
    return head + defs + '</defs>' + ''.join(body) + '</svg>\n'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('renders')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', '..', 'site', 'assets', 'pieces', 'studio'))
    ap.add_argument('--quality', type=int, default=90)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    total = {s: 0 for s in SIZES}
    feet = []
    for code in CODES:
        img = Image.open(os.path.join(a.renders, f'{code}.png')).convert('RGBA')
        if code[0] in CONTOUR:
            img = contour(img, *CONTOUR[code[0]])
        alpha = img.getchannel('A').point(lambda v: 255 if v > 128 else 0)
        feet.append(alpha.getbbox()[3] / img.height)
        for size in SIZES:
            path = os.path.join(a.out, f'{code}-{size}.webp')
            shrink(img, size).save(path, 'WEBP', quality=a.quality, alpha_quality=100, method=6)
            total[size] += os.path.getsize(path)
        with open(os.path.join(a.out, f'{code}.svg'), 'w') as f:
            f.write(svg(code))
    for size, n in total.items():
        print(f'{size} px: {n / 1024:.0f} KB for 12 pieces')
    print(f'svg: {sum(os.path.getsize(os.path.join(a.out, c + ".svg")) for c in CODES) / 1024:.0f} KB for 12 pieces')
    print(f'foot at {min(feet):.3f} to {max(feet):.3f} of the picture, from the top')


if __name__ == '__main__':
    main()

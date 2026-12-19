"""The shapes of the Studio pieces (#349), shared by the renderer and the vector set.

Pure Python, no dependencies. Five pieces are solids of revolution: each is a profile, a
list of (radius, height) points from the bottom centre round to the top centre, which the
renderer spins round the vertical axis and the vector set mirrors into a silhouette. The
knight is a side-view outline (x forward, y up, facing left) that the renderer turns into a
sculpted solid. Units are arbitrary; the king is 9 tall.
"""

from __future__ import annotations

import math

# ---------------------------------------------------------------- path building

def P(x: float, y: float, r: float = 0.05):
    """A corner of the path, rounded with radius ``r`` (0 keeps it sharp)."""
    return ('P', x, y, r)


def C(x: float, y: float):
    """A Bezier control point between two corners (one: quadratic, two: cubic)."""
    return ('C', x, y)


def _bez(pts, n):
    out = []
    for i in range(1, n + 1):
        t = i / n
        if len(pts) == 3:
            (a, b, c) = pts
            x = (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * b[0] + t * t * c[0]
            y = (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * b[1] + t * t * c[1]
        else:
            (a, b, c, d) = pts
            u = 1 - t
            x = u ** 3 * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t ** 3 * d[0]
            y = u ** 3 * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t ** 3 * d[1]
        out.append((x, y))
    return out


def _seg_len(pts):
    return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def build(nodes, step: float = 0.025, closed: bool = False):
    """Turn corners and control points into a dense polyline (points about ``step`` apart on curves)."""
    n = len(nodes)
    # Where each rounded corner starts and ends (T1, T2), from its neighbouring nodes.
    cut = {}
    for i, nd in enumerate(nodes):
        if nd[0] != 'P' or nd[3] <= 0:
            continue
        if not closed and (i == 0 or i == n - 1):
            continue
        v = (nd[1], nd[2])
        a = nodes[(i - 1) % n][1:3]
        b = nodes[(i + 1) % n][1:3]
        la, lb = math.dist(a, v), math.dist(b, v)
        if la == 0 or lb == 0:
            continue
        ua = ((a[0] - v[0]) / la, (a[1] - v[1]) / la)
        ub = ((b[0] - v[0]) / lb, (b[1] - v[1]) / lb)
        cos = max(-1.0, min(1.0, ua[0] * ub[0] + ua[1] * ub[1]))
        theta = math.acos(cos)
        if theta > math.pi - 1e-3:
            continue  # straight through
        t = nd[3] / math.tan(theta / 2)
        t = min(t, 0.45 * la, 0.45 * lb)
        cut[i] = ((v[0] + ua[0] * t, v[1] + ua[1] * t), v, (v[0] + ub[0] * t, v[1] + ub[1] * t))

    out = []
    pen = None
    ctrl = []
    order = list(range(n)) + ([0] if closed else [])
    for k, i in enumerate(order):
        nd = nodes[i]
        if nd[0] == 'C':
            ctrl.append((nd[1], nd[2]))
            continue
        v = (nd[1], nd[2])
        start, corner, end = cut.get(i, (v, None, v))
        if closed and k == len(order) - 1 and i in cut:
            start = cut[i][0]
        if pen is None:
            pen = end if (closed and corner) else start
            out.append(pen)
            if not closed and corner:
                pass
            ctrl = []
            continue
        if ctrl:
            pts = [pen, *ctrl, start]
            m = max(4, int(_seg_len(pts) / step))
            out += _bez(pts, m)
        else:
            out.append(start)
        ctrl = []
        pen = start
        if corner and not (closed and k == len(order) - 1):
            m = max(3, int(_seg_len([start, corner, end]) / step))
            out += _bez([start, corner, end], m)
            pen = end
    return out


# ---------------------------------------------------------------- the pieces

def base(R: float, h: float, top: float):
    """The shared foot: a rounded plinth, a bead and a cove, ending at radius ``top`` at height ``h``."""
    return [
        P(0, 0, 0),
        P(R, 0, 0.12),
        P(R, 0.26 * h, 0.12),
        P(0.90 * R, 0.30 * h, 0.04),
        C(0.99 * R, 0.40 * h),
        P(0.84 * R, 0.56 * h, 0.06),
        P(0.78 * R, 0.60 * h, 0.03),
        C(top * 1.0, 0.68 * h),
        P(top, h, 0.0),
    ]


def pawn():
    R, h = 2.15, 1.45
    return base(R, h, 1.10) + [
        C(1.05, 2.4),
        P(0.86, 3.05, 0.0),
        P(1.28, 3.12, 0.12),
        P(1.28, 3.32, 0.10),
        P(0.80, 3.40, 0.10),
        C(1.48, 3.62),
        C(1.48, 5.40),
        P(0, 5.40, 0),
    ]


def rook():
    R, h = 2.45, 1.55
    return base(R, h, 1.65) + [
        C(1.45, 2.5),
        P(1.50, 4.30, 0.0),
        P(1.78, 4.42, 0.06),
        P(1.78, 4.62, 0.06),
        P(1.66, 4.70, 0.04),
        C(1.80, 5.10),
        P(1.98, 5.30, 0.06),
        P(1.98, 6.30, 0.08),
        P(1.55, 6.30, 0.06),
        P(1.55, 6.02, 0.04),
        P(0, 6.02, 0),
    ]


def bishop():
    R, h = 2.35, 1.5
    return base(R, h, 1.10) + [
        C(0.92, 3.2),
        P(0.82, 4.25, 0.0),
        P(1.30, 4.35, 0.10),
        P(1.30, 4.55, 0.08),
        P(0.85, 4.62, 0.06),
        P(1.18, 4.78, 0.06),
        P(0.90, 4.92, 0.08),
        C(1.75, 5.55),
        C(1.40, 6.75),
        P(0.28, 7.38, 0.10),
        C(0.62, 7.55),
        C(0.55, 8.10),
        P(0, 8.12, 0),
    ]


def queen():
    R, h = 2.6, 1.6
    return base(R, h, 1.25) + [
        C(0.92, 3.6),
        P(0.96, 5.30, 0.0),
        P(1.45, 5.42, 0.12),
        P(1.45, 5.62, 0.08),
        P(0.95, 5.70, 0.06),
        P(1.30, 5.88, 0.06),
        P(1.00, 6.02, 0.08),
        C(1.40, 6.70),
        P(1.95, 7.55, 0.06),
        P(1.70, 7.62, 0.05),
        C(1.00, 7.70),
        P(0.45, 7.95, 0.08),
        C(0.70, 8.15),
        C(0.70, 8.75),
        P(0, 8.78, 0),
    ]


def king():
    R, h = 2.65, 1.6
    return base(R, h, 1.25) + [
        C(0.94, 3.6),
        P(0.99, 5.30, 0.0),
        P(1.50, 5.42, 0.12),
        P(1.50, 5.62, 0.08),
        P(0.98, 5.70, 0.06),
        P(1.34, 5.88, 0.06),
        P(1.02, 6.02, 0.08),
        C(1.55, 6.75),
        P(1.80, 7.25, 0.12),
        P(1.60, 7.42, 0.10),
        C(1.10, 7.58),
        C(0.75, 7.92),
        P(0, 7.96, 0),
    ]


# The king's cross, in the plane facing the camera: (half width, bottom, top) of the
# upright and the bar; the renderer bevels them.
KING_CROSS = {'post': (0.30, 7.45, 9.05), 'bar': (0.88, 8.02, 8.52)}

# The queen's coronet: V notches cut into the rim of the crown, a ball on every point.
QUEEN_CROWN = {'points': 8, 'notch': 0.62, 'ring': 1.82, 'top': 7.60, 'ball': 0.25, 'lift': 0.15}

# The bishop's mitre slit: a cut leaning from front-low-left to back-high-right.
BISHOP_SLIT = {'centre': (0.0, 6.55), 'angle': 38.0, 'width': 0.16, 'depth': 0.9}

# The rook's merlons: notches across the top.
ROOK_NOTCHES = {'count': 4, 'width': 0.56, 'depth': 0.58}

PROFILES = {'P': pawn, 'R': rook, 'B': bishop, 'Q': queen, 'K': king}


# ---------------------------------------------------------------- the knight

KNIGHT_BASE = (2.45, 1.55, 1.62)   # foot radius, foot height, radius at the top of the foot


def knight_base():
    R, h, top = KNIGHT_BASE
    return base(R, h, top) + [
        P(top + 0.14, h + 0.06, 0.07),
        P(top + 0.14, h + 0.24, 0.07),
        P(top - 0.10, h + 0.30, 0.05),
        P(0, h + 0.36, 0),
    ]


def knight_outline():
    """The side view of the head and neck, facing left, as a closed smooth outline."""
    return [
        P(-2.10, 1.50, 0.0),     # chest, sunk into the foot
        C(-2.60, 2.70),
        P(-1.25, 4.00, 0.30),    # throat
        C(-1.50, 4.35),
        P(-2.60, 4.30, 0.30),    # under the jaw
        P(-3.50, 4.45, 0.28),    # chin
        P(-3.78, 4.98, 0.30),    # lip
        P(-3.52, 5.58, 0.35),    # top of the muzzle
        P(-2.05, 6.95, 0.50),    # nose bridge up to the brow
        P(-1.55, 7.30, 0.15),    # forehead
        P(-1.10, 8.30, 0.10),    # ear tip
        P(-0.60, 7.65, 0.18),    # behind the ear
        C(0.60, 7.45),
        P(1.35, 6.60, 0.45),     # crest
        C(2.25, 5.30),
        P(2.15, 3.50, 0.40),     # back of the neck
        C(2.10, 2.40),
        P(2.20, 1.50, 0.0),
    ]


# Features of the head, in outline coordinates: the renderer carves or adds them.
KNIGHT_EYE = (-2.05, 6.42, 0.21)          # centre x, y, radius
KNIGHT_NOSTRIL = (-3.38, 5.28, 0.16)
KNIGHT_MOUTH = ((-3.80, 4.92), (-2.95, 4.70), 0.06)   # from, to, radius
# The mane: ridges along the back of the neck, as (x, y) points on the crest line.
KNIGHT_MANE = [(-0.50, 7.68), (0.35, 7.45), (1.05, 6.95), (1.62, 6.25), (1.98, 5.45),
               (2.12, 4.65), (2.12, 3.85), (2.10, 3.05), (2.14, 2.30)]
# The cheek: an ellipse (centre x, y, radius x, radius y) that bulges from the side of the head.
KNIGHT_CHEEK = (-1.45, 5.25, 1.00, 0.90)


def mirror_profile(pts):
    """A revolved profile's front silhouette as a closed polygon: right side up, left side down."""
    right = [(r, z) for r, z in pts]
    left = [(-r, z) for r, z in reversed(pts)]
    return right + left

"""Render the Studio pieces (#349) with Blender's Cycles.

    uv run --no-project --python 3.13 --with bpy==5.3.1 --with scikit-image \
        python scripts/pieces/render.py OUT_DIR [--size 2048] [--samples 64] [--only wN,bK]

Writes OUT_DIR/<code>.png (RGBA, transparent background) for the twelve pieces. Then run
build.py to make the files the site ships. Everything is made from shapes.py; nothing is
loaded from disk, so the output depends only on these two files and the Blender version.
"""

from __future__ import annotations

import argparse
import math
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shapes  # noqa: E402

# ------------------------------------------------------------------ settings

ELEVATION = 13.0        # degrees the camera looks down
ORTHO = 10.2            # height of the frame in model units (shared, so the pieces keep their sizes)
FLOOR = 0.035           # the front of the foot sits this far (of the frame) above the bottom edge
KNIGHT_TURN = -28.0     # degrees the knight turns its face towards the viewer
SEGMENTS = 256          # around a solid of revolution
GIRTH = 1.34            # every piece is drawn this much wider than tall, so it reads at icon size

WHITE = dict(color=(0.84, 0.75, 0.60), rough=0.36, coat=0.30, coat_rough=0.10, sss=0.12, exposure=-0.85)
BLACK = dict(color=(0.026, 0.023, 0.021), rough=0.38, coat=0.75, coat_rough=0.08, sss=0.0, exposure=-0.25)


# ------------------------------------------------------------------ helpers

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mesh_object(name, verts, faces, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.validate()
    me.update()
    if smooth:
        me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def revolve(name, profile, segments=SEGMENTS):
    """A solid of revolution from (r, z) points, bottom centre round to top centre."""
    verts, faces, rings = [], [], []
    for r, z in profile:
        if r < 1e-6:
            rings.append([len(verts)])
            verts.append((0.0, 0.0, z))
            continue
        ring = []
        for k in range(segments):
            a = 2 * math.pi * k / segments
            ring.append(len(verts))
            verts.append((r * math.cos(a), r * math.sin(a), z))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        if len(a) == 1:
            for k in range(segments):
                faces.append((a[0], b[k], b[(k + 1) % segments]))
        elif len(b) == 1:
            for k in range(segments):
                faces.append((a[k], a[(k + 1) % segments], b[0]))
        else:
            for k in range(segments):
                faces.append((a[k], a[(k + 1) % segments], b[(k + 1) % segments], b[k]))
    # Normals point outwards when the profile runs bottom to top on the +r side.
    ob = mesh_object(name, verts, faces)
    return ob


def cube(name, size, loc, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return ob


def boolean(target, cutter, op='DIFFERENCE'):
    m = target.modifiers.new('bool', 'BOOLEAN')
    m.operation = op
    m.object = cutter
    m.solver = 'EXACT'
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cutter, do_unlink=True)


def bevel(ob, width=0.035, segments=4, angle=40):
    m = ob.modifiers.new('bevel', 'BEVEL')
    m.width = width
    m.segments = segments
    m.limit_method = 'ANGLE'
    m.angle_limit = math.radians(angle)
    m.harden_normals = False
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=m.name)
    ob.data.shade_smooth()
    smooth_by_angle(ob, 35)


def smooth_by_angle(ob, deg):
    """Mark edges sharper than ``deg`` so shading stays crisp there and smooth elsewhere."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for e in bm.edges:
        if len(e.link_faces) == 2:
            e.smooth = e.calc_face_angle() < math.radians(deg)
    bm.to_mesh(ob.data)
    bm.free()


def join(obs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    bpy.ops.object.join()
    obs[0].name = name
    return obs[0]


# ------------------------------------------------------------------ the pieces

def make_pawn():
    return revolve('P', shapes.build(shapes.pawn()))


def make_rook():
    ob = revolve('R', shapes.build(shapes.rook()))
    n = shapes.ROOK_NOTCHES
    top = max(z for _, z in shapes.build(shapes.rook()))
    for k in range(n['count'] // 2):
        a = math.pi / n['count'] + k * 2 * math.pi / n['count']
        c = cube('cut', (n['width'], 6.0, 1.0), (0, 0, top - n['depth'] + 0.5), (0, 0, a))
        boolean(ob, c)
    bevel(ob, 0.04, 4)
    return ob


def make_bishop():
    ob = revolve('B', shapes.build(shapes.bishop()))
    s = shapes.BISHOP_SLIT
    # The slit faces the camera (-y) and cuts about half way through the mitre.
    c = cube('cut', (3.0, 3.0, s['width']), (0, -1.5 - 1.75 + s['depth'], s['centre'][1]),
             (0, math.radians(-s['angle']), 0))
    boolean(ob, c)
    bevel(ob, 0.03, 4)
    return ob


def make_queen():
    ob = revolve('Q', shapes.build(shapes.queen()))
    b = shapes.QUEEN_CROWN
    n = b['points']
    for k in range(n):
        # A V notch between two points of the crown: a square turned on its corner.
        a = 2 * math.pi * k / n - math.pi / 2
        c = cube('cut', (b['notch'], 1.6, b['notch']), (b['ring'] * math.cos(a), b['ring'] * math.sin(a), b['top']),
                 (0, math.radians(45), a - math.pi / 2))
        boolean(ob, c)
    bevel(ob, 0.03, 4)
    parts = [ob]
    for k in range(n):
        a = 2 * math.pi * (k + 0.5) / n - math.pi / 2
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=b['ball'],
                                             location=(b['ring'] * math.cos(a), b['ring'] * math.sin(a), b['top'] + b['ball'] * b['lift']))
        s = bpy.context.active_object
        s.data.shade_smooth()
        parts.append(s)
    return join(parts, 'Q')


def make_king():
    ob = revolve('K', shapes.build(shapes.king()))
    c = shapes.KING_CROSS
    w, z0, z1 = c['post']
    post = cube('post', (2 * w, 2 * w * 0.9, z1 - z0), (0, 0, (z0 + z1) / 2))
    w2, b0, b1 = c['bar']
    bar = cube('bar', (2 * w2, 2 * w * 0.9, b1 - b0), (0, 0, (b0 + b1) / 2))
    boolean(post, bar, 'UNION')
    bevel(post, 0.09, 5, 30)
    return join([ob, post], 'K')


def polygon_sdf(poly, xs, ys):
    """Signed distance (negative inside) from grid points to a closed polygon."""
    P = np.asarray(poly)
    X, Y = np.meshgrid(xs, ys, indexing='ij')
    d = np.full(X.shape, np.inf)
    inside = np.zeros(X.shape, bool)
    for i in range(len(P)):
        a, b = P[i], P[(i + 1) % len(P)]
        ab = b - a
        L = ab @ ab
        t = np.clip(((X - a[0]) * ab[0] + (Y - a[1]) * ab[1]) / (L if L else 1), 0, 1)
        dx = X - (a[0] + t * ab[0])
        dy = Y - (a[1] + t * ab[1])
        d = np.minimum(d, dx * dx + dy * dy)
        cond = ((a[1] > Y) != (b[1] > Y)) & (X < (b[0] - a[0]) * (Y - a[1]) / ((b[1] - a[1]) or 1e-12) + a[0])
        inside ^= cond
    d = np.sqrt(d)
    return np.where(inside, -d, d)


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def sstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def seg_dist(px, py, a, b):
    ab = np.subtract(b, a)
    t = np.clip(((px - a[0]) * ab[0] + (py - a[1]) * ab[1]) / (ab @ ab), 0, 1)
    return np.hypot(px - a[0] - t * ab[0], py - a[1] - t * ab[1]), t


def knight_head_sdf(step=0.02):
    outline = shapes.build(shapes.knight_outline(), step=0.02, closed=True)
    xs = np.arange(-4.0, 2.8, step)
    ys = np.arange(1.2, 8.6, step)
    zs = np.arange(-1.45, 1.45 + 1e-9, step)
    d2 = polygon_sdf(outline, xs, ys)                     # (nx, ny)
    X, Y = np.meshgrid(xs, ys, indexing='ij')
    # Half thickness: slim at the muzzle and the ears, full at the cheeks and the neck.
    t = 0.54 + 0.32 * sstep(-3.6, -1.3, X) + 0.14 * sstep(4.6, 2.4, Y) + 0.36 * sstep(2.5, 1.6, Y)
    t = t * (1 - 0.42 * sstep(7.25, 7.9, Y) * sstep(-1.8, -1.2, X))
    t = t[:, :, None]
    Z = np.abs(zs)[None, None, :]
    r = 0.78 * t
    qx = d2[:, :, None] + r
    qy = Z - t + r
    f = np.minimum(np.maximum(qx, qy), 0) + np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) - r
    Xg, Yg, Zg = X[:, :, None], Y[:, :, None], zs[None, None, :]
    tz = t[:, :, 0]

    def at(x, y):
        i = int(round((x - xs[0]) / step)); j = int(round((y - ys[0]) / step))
        return float(tz[i, j])

    # Cheeks: an ellipsoid on each side of the head.
    cx, cy, rx, ry = shapes.KNIGHT_CHEEK
    tc = at(cx, cy)
    for s in (-1, 1):
        e = np.sqrt(((Xg - cx) / rx) ** 2 + ((Yg - cy) / ry) ** 2 + ((Zg - s * (tc - 0.30)) / 0.50) ** 2)
        f = smin(f, (e - 1) * min(rx, ry, 0.5), 0.35)
    # The mane: a raised band along the crest, carved across into locks.
    mane = shapes.KNIGHT_MANE
    dm = np.full(X.shape, np.inf)
    tm = np.zeros(X.shape)
    acc = 0.0
    lens = [math.dist(mane[i], mane[i + 1]) for i in range(len(mane) - 1)]
    total = sum(lens)
    for i in range(len(mane) - 1):
        d, tt = seg_dist(X, Y, mane[i], mane[i + 1])
        better = d < dm
        dm = np.where(better, d, dm)
        tm = np.where(better, (acc + tt * lens[i]) / total, tm)
        acc += lens[i]
    # Locks: grooves across the back edge, leaning down the neck, in the mane's zone only.
    locks = 7
    pitch = total / locks
    along = tm * total + 0.8 * dm                                    # the grooves lean down the neck
    phase = np.abs((along / pitch) % 1.0 - 0.5) * pitch               # distance to the nearest groove
    zone = (dm < 0.9) & (tm > 0.10) & (tm < 0.93)
    groove = np.where(zone, 0.08 - phase, -1.0)                     # > 0 inside a groove
    deep = d2 + 0.30                                                 # > 0 within 0.30 of the outline
    cut = np.minimum(groove, deep)[:, :, None]
    f = smax(f, cut, 0.10)
    # The mane's edge: a soft channel on each side, parallel to the back of the neck.
    edge = np.hypot(np.where(zone, d2 + 0.62, 9.0)[:, :, None], np.abs(Zg) - t) - 0.075
    f = smax(f, -edge, 0.05)
    # Eyes: a socket with the eyeball in it.
    ex, ey, er = shapes.KNIGHT_EYE
    te = at(ex, ey)
    for s in (-1, 1):
        sock = np.sqrt((Xg - ex) ** 2 + (Yg - ey) ** 2 + (Zg - s * (te + 0.14)) ** 2) - (er + 0.12)
        f = smax(f, -sock, 0.06)
        ball = np.sqrt((Xg - ex) ** 2 + (Yg - ey) ** 2 + (Zg - s * (te - 0.10)) ** 2) - er
        f = smin(f, ball, 0.03)
    # Nostrils.
    nx_, ny_, nr = shapes.KNIGHT_NOSTRIL
    tn = at(nx_, ny_)
    for s in (-1, 1):
        nos = np.sqrt((Xg - nx_) ** 2 + (Yg - ny_) ** 2 + (Zg - s * (tn + 0.06)) ** 2) - nr
        f = smax(f, -nos, 0.05)
    # The mouth: a slit through the muzzle.
    (ma, mb, mr) = shapes.KNIGHT_MOUTH
    dmouth, _ = seg_dist(X, Y, ma, mb)
    f = smax(f, -(dmouth[:, :, None] - mr), 0.04)
    return f, (xs[0], ys[0], zs[0]), step


def make_knight():
    from skimage import measure
    base = revolve('Nbase', shapes.build(shapes.knight_base()))
    f, origin, step = knight_head_sdf()
    v, faces, _, _ = measure.marching_cubes(f, 0.0, spacing=(step, step, step))
    v = v + np.array(origin)
    # Outline coordinates (x forward, y up, z across) to Blender (x, -z... ): x stays, up is z.
    verts = np.stack([v[:, 0], v[:, 2], v[:, 1]], axis=1)
    head = mesh_object('Nhead', verts, faces[:, ::-1])
    m = head.modifiers.new('smooth', 'CORRECTIVE_SMOOTH')
    m.iterations = 6
    m.smooth_type = 'SIMPLE'
    m.use_only_smooth = True
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.modifier_apply(modifier=m.name)
    head.data.shade_smooth()
    ob = join([base, head], 'N')
    ob.rotation_euler = (0, 0, math.radians(KNIGHT_TURN))
    return ob


MAKERS = {'P': make_pawn, 'R': make_rook, 'B': make_bishop, 'Q': make_queen, 'K': make_king, 'N': make_knight}


# ------------------------------------------------------------------ scene

def material(name, p):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*p['color'], 1)
    b.inputs['Roughness'].default_value = p['rough']
    b.inputs['Coat Weight'].default_value = p['coat']
    b.inputs['Coat Roughness'].default_value = p['coat_rough']
    if p['sss']:
        b.inputs['Subsurface Weight'].default_value = p['sss']
        b.inputs['Subsurface Radius'].default_value = (1.0, 0.7, 0.5)
        b.inputs['Subsurface Scale'].default_value = 0.25
    return m


def area(name, loc, size, power, color=(1, 1, 1)):
    d = bpy.data.lights.new(name, 'AREA')
    d.size = size
    d.energy = power
    d.color = color
    o = bpy.data.objects.new(name, d)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    direction = Vector((0, 0, 4)) - Vector(loc)
    o.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    return o


def scene(size, samples, width=None):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.denoiser = 'OPENIMAGEDENOISE'
    sc.cycles.seed = 349
    sc.render.film_transparent = True
    sc.render.resolution_x = width or size
    sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.render.image_settings.color_depth = '16'
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    sc.render.threads_mode = 'AUTO'
    world = bpy.data.worlds.new('w')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.55, 0.56, 0.58, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.45
    sc.world = world
    # Light from the top left, as on every board: a big soft key, a fill and a rim.
    area('key', (-9, -9, 14), 9, 5200)
    area('fill', (10, -7, 5), 12, 900, (0.92, 0.95, 1.0))
    area('rim', (5, 10, 9), 6, 2600)
    area('rim2', (-7, 9, 6), 5, 900)
    cam_d = bpy.data.cameras.new('cam')
    cam_d.type = 'ORTHO'
    cam_d.ortho_scale = ORTHO * (width / size if width else 1)
    cam = bpy.data.objects.new('cam', cam_d)
    sc.collection.objects.link(cam)
    sc.camera = cam
    e = math.radians(ELEVATION)
    dist = 60
    # The camera looks at a point chosen so the front of the foot lands FLOOR above the frame's bottom.
    foot_front = 2.65 * GIRTH  # the widest foot's radius
    bottom_on_screen = -foot_front * math.sin(e)       # the front of the foot, in screen units up from the target's z=0
    zc = (ORTHO / 2 - FLOOR * ORTHO + bottom_on_screen) / math.cos(e)
    target = Vector((0, 0, zc))
    cam.location = target + Vector((0, -dist * math.cos(e), dist * math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
    return sc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('--size', type=int, default=2048)
    ap.add_argument('--samples', type=int, default=64)
    ap.add_argument('--only', default='')
    a = ap.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:])
    os.makedirs(a.out, exist_ok=True)
    only = set(filter(None, a.only.split(',')))
    reset()
    sc = scene(a.size, a.samples)
    mats = {'w': material('white', WHITE), 'b': material('black', BLACK)}
    objs = {k: MAKERS[k]() for k in 'KQRBNP' if not only or any(c[1] == k for c in only)}
    for ob in objs.values():
        ob.scale = (GIRTH, GIRTH, 1)
    for k, ob in objs.items():
        ob.hide_render = True
    for colour in 'wb':
        for k, ob in objs.items():
            code = colour + k
            if only and code not in only:
                continue
            ob.data.materials.clear()
            ob.data.materials.append(mats[colour])
            sc.view_settings.exposure = (WHITE if colour == 'w' else BLACK)['exposure']
            for o in objs.values():
                o.hide_render = o is not ob
            sc.render.filepath = os.path.join(a.out, f'{code}.png')
            bpy.ops.render.render(write_still=True)
            print('rendered', code, flush=True)


if __name__ == '__main__':
    main()

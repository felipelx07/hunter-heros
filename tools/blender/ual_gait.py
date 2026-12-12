"""Gait kinematics from any GLB clip (UAL or a retargeted champion).

Samples the skeleton of the file, walks the node hierarchy, and reports per clip
the world height of both ball joints, the stance phases, and the implied ground
speed of the planted foot (the mean backward velocity of the ball joint while it
is near the ground, i.e. the actor speed at which that foot does not slide).

    python v2/tools/blender/ual_gait.py [--glb path] [--json out.json] [--clips a,b] [--all]
"""
import argparse
import json
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
UAL = ROOT / 'assets/animation-library/UAL1_Standard.glb'
FPS = 30.0
LOCOMOTION = ('Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Walk_Formal_Loop', 'Crouch_Fwd_Loop', 'Push_Loop')
COMPONENTS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
DTYPES = {5120: ('b', 1), 5121: ('B', 1), 5122: ('h', 2), 5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}


def read_glb(path):
    buf = Path(path).read_bytes()
    if buf[:4] != b'glTF' or struct.unpack_from('<I', buf, 4)[0] != 2:
        raise ValueError(f'não é GLB 2.0: {path}')
    json_len = struct.unpack_from('<I', buf, 12)[0]
    doc = json.loads(buf[20:20 + json_len])
    rest = buf[20 + json_len:]
    blob = b''
    if rest:
        bin_len, bin_type = struct.unpack_from('<II', rest, 0)
        if bin_type == 0x004E4942:
            blob = rest[8:8 + bin_len]
    return doc, blob


def accessor(doc, blob, index):
    acc = doc['accessors'][index]
    view = doc['bufferViews'][acc['bufferView']]
    n = COMPONENTS[acc['type']]
    fmt, size = DTYPES[acc['componentType']]
    stride = view.get('byteStride') or n * size
    start = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
    return [struct.unpack_from('<' + fmt * n, blob, start + i * stride) for i in range(acc['count'])]


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz)


def qrot(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    cx, cy, cz = y * vz - z * vy, z * vx - x * vz, x * vy - y * vx
    ccx, ccy, ccz = y * cz - z * cy, z * cx - x * cz, x * cy - y * cx
    return (vx + 2 * (w * cx + ccx), vy + 2 * (w * cy + ccy), vz + 2 * (w * cz + ccz))


def node_trs(node):
    if 'matrix' in node:
        m = node['matrix']
        tx, ty, tz = m[12], m[13], m[14]
        sx = (m[0] ** 2 + m[1] ** 2 + m[2] ** 2) ** .5
        sy = (m[4] ** 2 + m[5] ** 2 + m[6] ** 2) ** .5
        sz = (m[8] ** 2 + m[9] ** 2 + m[10] ** 2) ** .5
        r = [[m[0] / sx, m[4] / sy, m[8] / sz], [m[1] / sx, m[5] / sy, m[9] / sz],
             [m[2] / sx, m[6] / sy, m[10] / sz]]
        tr = r[0][0] + r[1][1] + r[2][2]
        if tr > 0:
            s = (tr + 1) ** .5 * 2
            q = ((r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, .25 * s)
        elif r[0][0] > r[1][1] and r[0][0] > r[2][2]:
            s = (1 + r[0][0] - r[1][1] - r[2][2]) ** .5 * 2
            q = (.25 * s, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s)
        elif r[1][1] > r[2][2]:
            s = (1 + r[1][1] - r[0][0] - r[2][2]) ** .5 * 2
            q = ((r[0][1] + r[1][0]) / s, .25 * s, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s)
        else:
            s = (1 + r[2][2] - r[0][0] - r[1][1]) ** .5 * 2
            q = ((r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, .25 * s, (r[1][0] - r[0][1]) / s)
        return (tx, ty, tz), q, (sx, sy, sz)
    return (tuple(node.get('translation', (0, 0, 0))), tuple(node.get('rotation', (0, 0, 0, 1))),
            tuple(node.get('scale', (1, 1, 1))))


def sample(doc, blob, value, times, t):
    """valor interpolado por passo (o importador/exportador usa LINEAR)."""
    import bisect
    if len(times) == 1:
        return value[0]
    i = bisect.bisect_right(times, t) - 1
    i = max(0, min(i, len(times) - 2))
    span = times[i + 1] - times[i]
    a = 0.0 if span <= 0 else min(1.0, max(0.0, (t - times[i]) / span))
    v0, v1 = value[i], value[i + 1]
    if len(v0) == 4:   # quaternion: nlerp no hemisferio curto
        if sum(x * y for x, y in zip(v0, v1)) < 0:
            v1 = tuple(-c for c in v1)
        v = tuple((1 - a) * x + a * y for x, y in zip(v0, v1))
        n = sum(c * c for c in v) ** .5 or 1.0
        return tuple(c / n for c in v)
    return tuple((1 - a) * x + a * y for x, y in zip(v0, v1))


def analyse(path, wanted):
    doc, blob = read_glb(path)
    nodes = doc['nodes']
    names = [n.get('name', f'node{i}') for i, n in enumerate(nodes)]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', ()):
            parent[c] = i
    order, stack = [], [i for i in range(len(nodes)) if i not in parent]
    while stack:
        n = stack.pop(0)
        order.append(n)
        stack.extend(nodes[n].get('children', ()))
    result = {}
    for anim in doc.get('animations', []):
        if wanted and anim['name'] not in wanted:
            continue
        chans, times = {}, {}
        for ch in anim['channels']:
            sampler = anim['samplers'][ch['sampler']]
            node, path_ = ch['target']['node'], ch['target']['path']
            t = [v[0] for v in accessor(doc, blob, sampler['input'])]
            v = accessor(doc, blob, sampler['output'])
            chans[(node, path_)] = v
            times[(node, path_)] = t
        t0 = min(min(t) for t in times.values())
        t1 = max(max(t) for t in times.values())
        keys = max(len(t) for t in times.values())
        steps = 4 * keys
        shots = []
        for k in range(steps + 1):
            t = t0 + (t1 - t0) * k / steps
            world = {}
            for i in order:
                p, q, s = node_trs(nodes[i])
                for path_, slot in (('translation', 'p'), ('rotation', 'q'), ('scale', 's')):
                    if (i, path_) in chans:
                        v = sample(doc, blob, chans[(i, path_)], times[(i, path_)], t)
                        if slot == 'p':
                            p = v
                        elif slot == 'q':
                            q = v
                        else:
                            s = v
                if i in parent:
                    pw, pq, ps = world[parent[i]]
                else:
                    pw, pq, ps = (0, 0, 0), (0, 0, 0, 1), (1, 1, 1)
                sc = (ps[0] * s[0], ps[1] * s[1], ps[2] * s[2])
                off = qrot(pq, (p[0] * ps[0], p[1] * ps[1], p[2] * ps[2]))
                world[i] = ((pw[0] + off[0], pw[1] + off[1], pw[2] + off[2]), qmul(pq, q), sc)
            shots.append((t, {names[i]: world[i][0] for i in world}))
        dt = (t1 - t0) / steps
        clip = dict(source=Path(path).name, start=round(t0, 4), end=round(t1, 4),
                    duration=round(t1 - t0, 3), keys=keys, samples=steps + 1, feet={})
        for side in ('l', 'r'):
            ball = f'ball_{side}'
            if not any(ball in s for _, s in shots):
                continue
            pts = [(t, s[ball]) for t, s in shots if ball in s]
            lo = min(p[1][1] for p in pts)
            n = len(pts) - 1
            period = pts[-1][0] - pts[0][0]
            mask = [p[1][1] <= lo + .03 for p in pts]
            best = (0, 0)
            for start in range(n):
                if not mask[start]:
                    continue
                length = 0
                while length < n and mask[(start + length) % n]:
                    length += 1
                if length > best[1]:
                    best = (start, length)
            ground = [(pts[(best[0] + k) % n][0] + (period if best[0] + k >= n else 0),
                       pts[(best[0] + k) % n][1]) for k in range(best[1])]
            vel = []
            for a, b in zip(ground, ground[1:]):
                gap = b[0] - a[0]
                if 1e-6 < gap <= 3 * dt:
                    vel.append((b[1][2] - a[1][2]) / gap)
            speed = -sum(vel) / len(vel) if vel else 0.0
            clip['feet'][side] = dict(min_height=round(lo, 4),
                                      stance_time=round(ground[-1][0] - ground[0][0], 3) if ground else 0,
                                      travel=round(ground[-1][1][2] - ground[0][1][2], 4) if ground else 0,
                                      speed=round(speed, 3),
                                      z=[round(min(p[1][2] for p in pts), 3), round(max(p[1][2] for p in pts), 3)],
                                      y=[round(min(p[1][1] for p in pts), 3), round(max(p[1][1] for p in pts), 3)])
        speeds = [f['speed'] for f in clip['feet'].values()]
        clip['implied_speed'] = round(sum(speeds) / len(speeds), 3) if speeds else 0.0
        result[anim['name']] = clip
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--glb', default=str(UAL))
    ap.add_argument('--json', default='')
    ap.add_argument('--clips', default='')
    ap.add_argument('--all', action='store_true')
    args = ap.parse_args()
    wanted = () if args.all else tuple(c.strip() for c in (args.clips or ','.join(LOCOMOTION)).split(',') if c.strip())
    result = analyse(args.glb, wanted)
    text = json.dumps(result, indent=1)
    if args.json:
        Path(args.json).write_text(text, encoding='utf8')
    print(text)


if __name__ == '__main__':
    main()

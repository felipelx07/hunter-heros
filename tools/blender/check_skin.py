"""Auditoria numerica de um campeao publicado (GLB): repouso, pesos, deformacao e pe.

    blender --background --python-exit-code 1 --python check_skin.py -- <glb> <out.json> [--clips Walk,Run]

1. osso dentro da malha: para 12 pontos do eixo de cada osso de deformacao, o ponto
   mais proximo da superficie e o angulo com a normal (dentro = dot > 0).
2. pesos: influencias por vertice, soma, e vertices cujo osso dominante esta mais
   longe que o osso mais proximo (misbind), por distancia.
3. deformacao: para cada clipe/quadro, area de cada triangulo / area em repouso no
   malha avaliada (skinning real do Blender); conta esmagados (< 0.15) e esticados (> 6).
4. altura minima do ball/heel por clipe (pe abaixo do chao).
"""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
glb, out_path = argv[0], argv[1]
clips = [c for c in (argv[2].split(',') if len(argv) > 2 else ['Walk', 'Run', 'Idle', 'Attack', 'Death'])]
BODY = ('upperarm', 'lowerarm', 'thigh', 'calf', 'foot', 'spine', 'pelvis', 'Head', 'neck_01', 'hand')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=glb)
rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
mesh = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
# repouso: sem action ativa e sem trilhas NLA tocando
anim = rig.animation_data
if anim:
    anim.action = None
    for t in anim.nla_tracks:
        t.mute = True
bpy.context.scene.frame_set(0)
bpy.context.view_layer.update()
report = {'glb': Path(glb).name, 'tris': len(mesh.data.loop_triangles) or 0,
          'verts': len(mesh.data.vertices), 'bones': len(rig.data.bones),
          'joint_groups': len(mesh.vertex_groups)}
mesh.data.calc_loop_triangles()
report['tris'] = len(mesh.data.loop_triangles)

# ---------- 1. osso dentro da malha (ray casting: impar = dentro)
dg = bpy.context.evaluated_depsgraph_get()
bvh = BVHTree.FromObject(mesh, dg)
inv = mesh.matrix_world.inverted()


def count_hits(origin, direction):
    hits, start = 0, origin.copy()
    for _ in range(64):
        loc, normal, index, dist = bvh.ray_cast(start, direction, 8.0)
        if loc is None:
            break
        hits += 1
        start = loc + direction * 1e-5
    return hits


inside = {}
for bone in rig.data.bones:
    if not any(k in bone.name for k in BODY):
        continue
    a = bone.head_local
    b = bone.tail_local
    hits = 0
    dists = []
    for t in np.linspace(.15, .85, 10):
        p = inv @ (rig.matrix_world @ a.lerp(b, float(t)))
        votes = 0
        for d in (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0.34, 0.34, 0.88))):
            if count_hits(p, d) % 2 == 1:
                votes += 1
        hits += 1 if votes >= 2 else 0
        loc, normal, index, dist = bvh.find_nearest(p)
        if dist is not None:
            dists.append(dist)
    inside[bone.name] = dict(inside_ratio=round(hits / 10, 2),
                             mean_dist=round(float(np.mean(dists)), 4) if dists else None)
report['bones_inside'] = inside
report['bones_inside_ok'] = all(v['inside_ratio'] >= .8 for v in inside.values())

# ---------- 2. pesos
groups = {g.index: g.name for g in mesh.vertex_groups}
bone_head = {b.name: np.array(b.head_local) for b in rig.data.bones}
bone_tail = {b.name: np.array(b.tail_local) for b in rig.data.bones}


def seg_dist(p, a, b):
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    d = p - (a + t * ab)
    return float(np.sqrt(d @ d))


worst_sum = 0.0
misbind = 0
inf_hist = {}
dominant_dist = []
for v in mesh.data.vertices:
    gs = sorted(((g.weight, groups[g.group]) for g in v.groups if g.weight > 1e-4), reverse=True)
    if not gs:
        continue
    inf_hist[len(gs)] = inf_hist.get(len(gs), 0) + 1
    total = sum(w for w, _ in gs)
    worst_sum = max(worst_sum, abs(total - 1.0))
    if gs[0][1] in bone_head:
        d_dom = seg_dist(np.array(v.co), bone_head[gs[0][1]], bone_tail[gs[0][1]])
        dominant_dist.append(d_dom)
        near = min(seg_dist(np.array(v.co), bone_head[n], bone_tail[n])
                   for n in bone_head if n in BODY)
        if d_dom > near * 1.8 + .03:
            misbind += 1
report['weights'] = dict(influences={str(k): v for k, v in sorted(inf_hist.items())},
                         max_sum_error=round(worst_sum, 5), misbind=misbind,
                         dominant_dist_p95=round(float(np.percentile(dominant_dist, 95)), 4),
                         dominant_dist_max=round(float(max(dominant_dist)), 4))

# ---------- 3. deformacao por clipe
rest = mesh.data
rest.calc_loop_triangles()
tri_idx = np.array([list(t.vertices) for t in rest.loop_triangles], dtype=np.int64)
coords_rest = np.empty(len(rest.vertices) * 3)
rest.vertices.foreach_get('co', coords_rest)
coords_rest = coords_rest.reshape(-1, 3)


def tri_areas(pts):
    p = pts[tri_idx]
    return .5 * np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1)


areas_rest = tri_areas(coords_rest)
actions = {a.name: a for a in bpy.data.actions}
res = {}
anim.use_nla = False
for clip in clips:
    act = actions.get(clip)
    if act is None:
        continue
    anim.action = act
    try:
        anim.action_slot = act.slots[0]
    except (AttributeError, IndexError):
        pass
    f0, f1 = act.frame_range
    worst = dict(collapsed=0, stretched=0, min_ratio=9e9, max_ratio=0, frame=int(f0))
    ball_min = 9e9
    for f in range(int(round(f0)), int(round(f1)) + 1):
        bpy.context.scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        ev = mesh.evaluated_get(dg)
        me = ev.to_mesh()
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get('co', co)
        ev.to_mesh_clear()
        if len(co) // 3 != len(coords_rest):
            break
        ratio = tri_areas(co.reshape(-1, 3)) / np.maximum(areas_rest, 1e-12)
        vis = areas_rest > 1e-5      # triangulos visiveis (> 0,1 cm2 em repouso)
        collapsed = int((ratio[vis] < .15).sum())
        stretched = int((ratio[vis] > 6).sum())
        if ratio.min() < worst['min_ratio']:
            worst.update(min_ratio=float(ratio.min()), frame=f)
        worst['max_ratio'] = max(worst['max_ratio'], float(ratio.max()))
        worst['collapsed'] = max(worst['collapsed'], collapsed)
        worst['stretched'] = max(worst['stretched'], stretched)
        rigev = rig.evaluated_get(dg)
        for name in ('ball_l', 'ball_r'):
            z = (rigev.matrix_world @ rigev.pose.bones[name].head).z
            ball_min = min(ball_min, z)
    res[clip] = dict(frames=int(round(f1)) - int(round(f0)), collapsed=worst['collapsed'],
                     stretched=worst['stretched'],
                     visible_tris=int(vis.sum()),
                     collapsed_pct=round(100 * worst['collapsed'] / max(1, int(vis.sum())), 3),
                     stretched_pct=round(100 * worst['stretched'] / max(1, int(vis.sum())), 3),
                     min_area_ratio=round(worst['min_ratio'], 3),
                     max_area_ratio=round(worst['max_ratio'], 3),
                     worst_frame=worst['frame'], ball_min_z=round(ball_min, 4))
    # onde estao os piores triangulos (no repouso, para localizar no corpo)
    bpy.context.scene.frame_set(worst['frame'])
    dg = bpy.context.evaluated_depsgraph_get()
    me = mesh.evaluated_get(dg).to_mesh()
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    mesh.evaluated_get(dg).to_mesh_clear()
    ratio = tri_areas(co.reshape(-1, 3)) / np.maximum(areas_rest, 1e-12)
    order = np.argsort(ratio)
    def describe(idx):
        out = []
        for i in idx:
            tri = tri_idx[i]
            centre = coords_rest[tri].mean(0)
            bones = []
            for vi in tri:
                gs = sorted(((g.weight, groups[g.group]) for g in mesh.data.vertices[int(vi)].groups),
                            reverse=True)
                if gs:
                    bones.append(f'{gs[0][1]}:{gs[0][0]:.2f}')
            out.append(dict(ratio=round(float(ratio[i]), 3),
                            rest_xyz=[round(float(c), 3) for c in centre], bones=bones))
        return out
    res[clip]['worst'] = describe(order[-3:][::-1])
    res[clip]['flattest'] = describe(order[:3])
report['deform'] = res
out = Path(out_path)
out.write_text(json.dumps(report, indent=1), encoding='utf8')
print(json.dumps(report, indent=1))

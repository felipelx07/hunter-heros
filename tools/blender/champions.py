"""Campeoes com o esqueleto humanoide da UAL, skin suave e clipes originais.

Por classe: importa a malha full da Tripo (982 k tris), solda, decima para hero e
mid, encaixa o repouso da armadura UAL (65 juntas, nomes Mixamo) na anatomia da
malha, calcula pesos suaves (max 4 influencias) e copia os clipes da UAL por nome
de osso. Sem retarget matematico de posicao: a pose de referencia e o primeiro
quadro do Idle_Loop da UAL; cada quadro aplica a rotacao de mundo
    D_b(t) = W_b(t) * R_b^-1
ao repouso encaixado da malha, e a pose local vira
    q'_b = R'_b^-1 * (D_p^-1 * D_b) * R'_b
com translacao apenas no pelvis (escalada pela proporcao UAL->malha). Os clipes
mantem as chaves de origem (reamostragem so na uniao dos tempos de chave).

    blender --background --python-exit-code 1 --python v2/tools/blender/champions.py -- \
        [--only vanguarda,cacadora] [--lods hero,mid] [--source high|20k] \
        [--skin distance|heat] [--out DIR] [--no-export]

Saida: <out>/champions/<classe>_{hero,mid}.glb + <out>/build.json
"""
import argparse
import json
import sys
import time
from math import pi

import bmesh
import bpy
import numpy as np
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Matrix, Quaternion, Vector

sys.dont_write_bytecode = True
from pathlib import Path  # noqa: E402

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SRC = ROOT / 'assets'
UAL_PATH = SRC / 'animation-library/UAL1_Standard.glb'
DEFAULT_OUT = ROOT / 'v2/public/assets/.asset-build'
CLASSES = ('vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino')
# clipe no jogo -> nome real na UAL. Run_Loop nao existe: Jog_Fwd_Loop e o passo
# de corrida (5,9 m/s implicitos); Attack sem arma = Punch_Cross (1,0 s).
CLIPS = (
    ('Idle', 'Idle_Loop'),
    ('Walk', 'Walk_Loop'),
    ('Run', 'Jog_Fwd_Loop'),
    ('Attack', 'Punch_Cross'),
    ('Death', 'Death01'),
    ('Hit', 'Hit_Chest'),
)
HERO_TRIS = 100_000
MID_TRIS = 24_000
HERO_TEX = 1024
MID_TEX = 512
TURN = Matrix.Rotation(-pi / 2, 4, 'Z')   # malha nasce +X frente / +Y esquerda

# Pontos na convencao de origem da malha: X = frente, Y = esquerda, Z = cima,
# altura 1,00 m, pes em z=0. Medidos nas fatias da source-high (--scan).
# spine = (pelvis, spine_01, spine_02, spine_03, neck_01, Head) em (x, z).
# leg = (quadril, joelho, tornozelo, ball, ponta do pe), lado esquerdo, (x,y,z).
# arm = (clavicula, ombro, cotovelo, punho, mao), lado esquerdo, (x,y,z).
SPEC = {
    'vanguarda': dict(
        spine=((0, .500), (0, .575), (0, .645), (0, .715), (.020, .845), (.030, .900)),
        leg=((0, .085, .495), (.005, .125, .275), (.020, .150, .058), (.095, .155, .030), (.140, .155, .025)),
        arm=((0, .045, .735), (0, .170, .762), (.020, .215, .645), (.040, .250, .535), (.050, .258, .445)),
        skirt=.36,
    ),
    'cacadora': dict(
        spine=((0, .500), (0, .570), (0, .640), (0, .710), (.010, .835), (.020, .885)),
        leg=((0, .065, .495), (0, .075, .275), (0, .100, .055), (.060, .100, .028), (.100, .100, .022)),
        arm=((0, .035, .715), (0, .125, .738), (.010, .170, .625), (.020, .215, .530), (.030, .235, .445)),
        skirt=.30,
        props=(('spine_03', (-.035, .200, .865), (-.030, .225, .955), .070),
               ('pelvis', (-.070, -.240, .270), (-.070, -.240, .400), .055)),
    ),
    'batedor': dict(
        spine=((0, .500), (0, .570), (0, .640), (0, .710), (.010, .830), (.020, .885)),
        leg=((0, .070, .495), (0, .080, .275), (0, .100, .055), (.050, .100, .028), (.090, .100, .022)),
        arm=((0, .030, .710), (0, .115, .730), (0, .155, .625), (0, .205, .545), (.010, .225, .465)),
        skirt=.28,
    ),
    'arcanista': dict(
        spine=((0, .500), (.020, .570), (.040, .640), (.055, .710), (.070, .830), (.080, .885)),
        leg=((0, .075, .495), (.010, .090, .275), (.020, .100, .060), (.080, .100, .030), (.120, .100, .025)),
        arm=((.050, .040, .705), (.030, .120, .722), (.050, .150, .630), (.130, .190, .550), (.160, .200, .480)),
        skirt=.34,
    ),
    'lanceiro': dict(
        spine=((0, .500), (0, .570), (0, .640), (0, .715), (.010, .840), (.020, .895)),
        leg=((0, .075, .500), (0, .100, .280), (0, .115, .055), (.060, .115, .028), (.100, .115, .022)),
        arm=((-.010, .040, .735), (-.010, .150, .745), (-.020, .200, .630), (-.010, .250, .545), (0, .265, .480)),
        arm_r=((-.010, .040, .735), (-.010, .150, .745), (-.015, .205, .635), (.005, .195, .590), (.020, .190, .560)),
        skirt=.30,
        weapons=(('hand_r', (.010, -.160, .030), (.115, -.275, 1.010), .030),),
    ),
    'assassino': dict(
        spine=((0, .500), (.010, .570), (.020, .640), (.030, .710), (.030, .835), (.040, .890)),
        leg=((0, .080, .495), (0, .105, .275), (.010, .120, .060), (.070, .120, .030), (.110, .120, .025)),
        arm=((.010, .040, .730), (.010, .150, .738), (.030, .220, .610), (.070, .270, .540), (.080, .285, .495)),
        skirt=.30, cape=.45,
        props=(('pelvis', (.000, -.150, .530), (.000, -.150, .610), .070),
               ('pelvis', (.000, .150, .530), (.000, .150, .610), .070)),
    ),
}
DEFORM = (
    'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head',
    'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
    'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
    'thigh_l', 'calf_l', 'foot_l', 'ball_l', 'ball_leaf_l',
    'thigh_r', 'calf_r', 'foot_r', 'ball_r', 'ball_leaf_r',
)


def log(*a):
    print('[champions]', *a, flush=True)


def P(p, mirror=False):
    """Ponto da spec (X frente, Y esquerda) para o espaco final (+Z frente, +X esq)."""
    v = (p[0], 0.0, p[1]) if len(p) == 2 else (p[0], p[1], p[2])
    return TURN @ Vector((v[0], -v[1] if mirror else v[1], v[2]))


# ------------------------------------------------------------------ io

def load_glb(path):
    before = set(bpy.data.objects)
    if bpy.ops.import_scene.gltf(filepath=str(path), disable_bone_shape=True) != {'FINISHED'}:
        raise RuntimeError(f'import falhou: {path}')
    return [o for o in bpy.context.scene.objects if o not in before]


def tris(mesh):
    mesh.data.calc_loop_triangles()
    return len(mesh.data.loop_triangles)


def weld(mesh, dist=1e-5):
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    before = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(mesh.data)
    bm.free()
    mesh.data.update()
    return before, len(mesh.data.vertices)


def decimate(mesh, target):
    """Colapso iterativo (mesmo criterio do pipeline.py), malha ja soldada."""
    count = tris(mesh)
    if target is None or count <= target:
        return
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    for attempt in range(5):
        current = tris(mesh)
        if current <= target * 1.02:
            break
        mod = mesh.modifiers.new('lod', 'DECIMATE')
        mod.ratio = min(1.0, target / current)
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
        log(f'  decimate {mesh.name} pass {attempt + 1}: {current} -> {tris(mesh)}')
        if tris(mesh) >= current:
            break


def bake_turn(mesh):
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    mesh.rotation_mode = 'XYZ'
    mesh.rotation_euler = (0, 0, -pi / 2)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)


def resize_images(limit):
    for image in bpy.data.images:
        width, height = image.size
        if max(width, height) <= limit or not min(width, height) or not image.users:
            continue
        factor = limit / max(width, height)
        size = (max(1, round(width * factor)), max(1, round(height * factor)))
        log(f'  resize {image.name}: {width}x{height} -> {size[0]}x{size[1]}')
        image.scale(*size)


# ------------------------------------------------------------------ esqueleto

def hierarchy(rig):
    kids = {b.name: [c.name for c in b.children] for b in rig.data.bones}
    order, queue = [], [b.name for b in rig.data.bones if b.parent is None]
    while queue:
        n = queue.pop(0)
        order.append(n)
        queue.extend(kids[n])
    return order


def fit_rest(rig, spec):
    """Encaixa o repouso da UAL na anatomia da malha (edicao in place)."""
    old = {b.name: b.matrix_local.copy() for b in rig.data.bones}
    olddir = {}
    for b in rig.data.bones:
        d = b.tail_local - b.head_local
        olddir[b.name] = d.normalized() if d.length > 1e-9 else Vector((0, 1, 0))

    targets = {}
    names = ('pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01')
    sp = [P(p) for p in spec['spine']]
    for i, name in enumerate(names):
        targets[name] = (sp[i], sp[i + 1])
    targets['Head'] = (sp[5], sp[5] + Vector((0, 0, .105)))
    for side, mirror in (('l', False), ('r', True)):
        leg = spec['leg_r'] if (side == 'r' and 'leg_r' in spec) else spec['leg']
        arm = spec['arm_r'] if (side == 'r' and 'arm_r' in spec) else spec['arm']
        hip, knee, ankle, ball, toe = (P(p, mirror) for p in leg)
        clav, shoulder, elbow, wrist, hand = (P(p, mirror) for p in arm)
        targets[f'thigh_{side}'] = (hip, knee)
        targets[f'calf_{side}'] = (knee, ankle)
        targets[f'foot_{side}'] = (ankle, ball)
        targets[f'ball_{side}'] = (ball, toe)
        targets[f'ball_leaf_{side}'] = (toe, toe + (toe - ball).normalized() * .045)
        targets[f'clavicle_{side}'] = (clav, shoulder)
        targets[f'upperarm_{side}'] = (shoulder, elbow)
        targets[f'lowerarm_{side}'] = (elbow, wrist)
        targets[f'hand_{side}'] = (wrist, hand)

    ual_leg = (old['thigh_l'].translation - old['foot_l'].translation).length
    fit_leg = (targets['thigh_l'][0] - targets['foot_l'][0]).length
    scale = fit_leg / ual_leg
    log(f'  proporcao UAL->malha {scale:.4f} (perna {ual_leg:.3f} -> {fit_leg:.3f} m)')

    order = hierarchy(rig)
    new = {}
    for name in order:
        b = rig.data.bones[name]
        if name in targets:
            new[name] = targets[name]
            continue
        parent = b.parent.name if b.parent else None
        if parent is None:
            new[name] = (b.head_local.copy(), b.tail_local.copy())
            continue
        ph, pt = new[parent]
        u = (pt - ph).normalized()
        R = olddir[parent].rotation_difference(u).to_matrix().to_4x4()
        length_old = (b.tail_local - b.head_local).length
        length_parent_old = (old[parent].to_3x3() @ Vector((0, 1, 0))).length
        C = (Matrix.Translation(ph) @ R @ Matrix.Scale((pt - ph).length / length_parent_old, 4)
             @ Matrix.Translation(-old[parent].translation))
        m = C @ old[name]
        head = m.translation.copy()
        new[name] = (head, head + (m.to_3x3() @ Vector((0, length_old, 0))))

    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        eb = rig.data.edit_bones
        for name in order:
            e = eb[name]
            head, tail = new[name]
            if (tail - head).length < 1e-4:
                tail = head + Vector((0, 0, 1e-3))
            e.head, e.tail = head, tail
            if name in targets:
                up = olddir[name].rotation_difference((tail - head).normalized()) @ \
                    (old[name].to_3x3() @ Vector((0, 0, 1)))
            else:
                parent = e.parent.name if e.parent else None
                if parent:
                    u = (new[parent][1] - new[parent][0]).normalized()
                    up = olddir[parent].rotation_difference(u) @ \
                        (old[name].to_3x3() @ Vector((0, 0, 1)))
                else:
                    up = old[name].to_3x3() @ Vector((0, 0, 1))
            e.align_roll(up)
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.update()
    rest = {b.name: b.matrix_local.copy() for b in rig.data.bones}
    for name, (head, tail) in targets.items():
        err = (rest[name].translation - head).length
        if err > 1e-4:
            raise RuntimeError(f'{name}: repouso fora do alvo em {err:.4f} m')
    return rest, scale


# ------------------------------------------------------------------ clipes

def evaluate(rig):
    dg = bpy.context.evaluated_depsgraph_get()
    return {b.name: b.matrix.copy() for b in rig.evaluated_get(dg).pose.bones}


def sample_clips(rig):
    """Grava W_b(t) (osso no espaco da armadura) de cada clipe, antes de mexer no repouso."""
    anim = rig.animation_data
    tracks = {t.name: t for t in anim.nla_tracks}
    for t in anim.nla_tracks:
        t.mute = True
    out = {}
    for game, source in (*CLIPS, ('_neutral', 'A_TPose')):
        track = tracks.get(source)
        if track is None or not track.strips:
            raise RuntimeError(f'clipe ausente na UAL: {source}')
        strip = track.strips[0]
        action = strip.action
        bag = action_get_channelbag_for_slot(action, strip.action_slot)
        frames = sorted({round(k.co.x, 5) for f in bag.fcurves for k in f.keyframe_points})
        if game == '_neutral':
            frames = frames[:1]          # A_TPose e estatico: basta o primeiro quadro
        anim.action = action
        anim.action_slot = strip.action_slot
        poses = {}
        for f in frames:
            bpy.context.scene.frame_set(int(f), subframe=f - int(f))
            poses[f] = evaluate(rig)
        out[game] = dict(source=source, action=action, slot=strip.action_slot,
                         frames=frames, poses=poses)
        log(f'  amostrado {game} <- {source}: {len(frames)} chaves '
            f'{frames[0]:.2f}..{frames[-1]:.2f}')
    anim.action = None
    for t in anim.nla_tracks:
        t.mute = False
    return out


def set_curve(fc, frames, values):
    """Substitui as chaves da curva pelos valores dados (nas mesmas chaves)."""
    while len(fc.keyframe_points):
        fc.keyframe_points.remove(fc.keyframe_points[-1], fast=True)
    fc.keyframe_points.add(len(frames))
    for k, f, v in zip(fc.keyframe_points, frames, values):
        k.co = (f, v)
        k.interpolation = 'LINEAR'
    fc.update()


def rewrite_actions(rig, clips, rest, scale):
    """Reescreve as curvas com a pose retargetada, preservando os tempos de chave.

    Referencia por osso: o A_TPose (neutro) para tronco/pernas/pes, para nao herdar
    o twist do Idle e deixar um pe 19 cm a frente do outro; o Idle para bracos e maos,
    cuja pose de repouso (bracos abaixados) e a da malha. Translacao do pelvis vem do
    Idle (altura natural, sem agachar o campeao).
    """
    neutral = clips['_neutral']['poses'][clips['_neutral']['frames'][0]]
    idle0 = clips['Idle']['poses'][clips['Idle']['frames'][0]]
    ARM = ('clavicle', 'upperarm', 'lowerarm', 'hand', 'index', 'middle', 'pinky', 'ring', 'thumb')

    def ref(name):
        return (idle0 if name.startswith(ARM) else neutral)[name]

    report = {}
    every = [b.name for b in rig.data.bones]
    for game, clip in clips.items():
        if game.startswith('_'):
            continue
        action = clip['action']
        frames, poses = clip['frames'], clip['poses']
        bag = action_get_channelbag_for_slot(action, clip['slot'])
        curves = {(f.data_path, f.array_index): f for f in bag.fcurves}
        quats, prev = {}, {}
        for name in every:
            A = rest[name].to_3x3()
            Ainv = A.inverted()
            parent = rig.data.bones[name].parent
            series = []
            for f in frames:
                Dw = poses[f][name].to_3x3().normalized() @ ref(name).to_3x3().normalized().inverted()
                if parent is None:
                    Dp = Matrix.Identity(3)
                else:
                    Dp = poses[f][parent.name].to_3x3().normalized() @ \
                        ref(parent.name).to_3x3().normalized().inverted()
                q = (Ainv @ (Dp.inverted() @ Dw) @ A).to_quaternion()
                if name in prev and prev[name].dot(q) < 0:
                    q.negate()
                prev[name] = q
                series.append(q)
            quats[name] = series
        pel = 'pelvis'
        ref_pel = neutral[pel].copy()
        locs = []
        for f in frames:
            D = poses[f][pel] @ ref_pel.inverted()
            basis = rest[pel].inverted() @ D @ rest[pel]
            locs.append([c * scale for c in basis.to_translation()])
        for name, series in quats.items():
            for i in range(4):
                fc = curves.get((f'pose.bones["{name}"].rotation_quaternion', i))
                if fc is not None:
                    set_curve(fc, frames, [q[i] for q in series])
        for i in range(3):
            fc = curves.get((f'pose.bones["{pel}"].location', i))
            if fc is not None:
                set_curve(fc, frames, [v[i] for v in locs])
        # fora do pelvis, translacao e escala sao constantes: nao exportar
        for name in every:
            if name == pel:
                continue
            for path in (f'pose.bones["{name}"].location', f'pose.bones["{name}"].scale'):
                for i in range(4):
                    fc = curves.get((path, i))
                    if fc is not None:
                        bag.fcurves.remove(fc)
        action.name = f'{rig.name}_{game}'
        kept = len(bag.fcurves)
        keys = max(len(fc.keyframe_points) for fc in bag.fcurves)
        report[game] = dict(source=clip['source'], frames=len(frames), curves=kept, keys=keys,
                            duration=round(frames[-1] / 30.0, 3))
        log(f'  acao {game} <- {clip["source"]}: {len(frames)} chaves, {kept} curvas')
    return report


def ground_clamp(rig, clips, rest, margin=.001):
    """Alinha o clipe na vertical: o pe mais baixo toca o chao no repouso (por clipe)."""
    anim = rig.animation_data
    scene = bpy.context.scene
    rest_z = min(rest[n].translation.z for n in ('ball_l', 'ball_r'))
    offsets = {}
    use_nla = anim.use_nla
    anim.use_nla = False
    try:
        for game in [g for g, _ in CLIPS]:
            act = bpy.data.actions.get(f'{rig.name}_{game}')
            if act is None:
                continue
            anim.action = act
            try:
                anim.action_slot = act.slots[0]
            except (AttributeError, IndexError):
                pass
            bag = action_get_channelbag_for_slot(act, anim.action_slot)
            curves = {f.array_index: f for f in bag.fcurves
                      if f.data_path == 'pose.bones["pelvis"].location'}
            f0, f1 = int(round(act.frame_range[0])), int(round(act.frame_range[1]))
            lo = 9e9
            for f in range(f0, f1 + 1):
                scene.frame_set(f)
                dg = bpy.context.evaluated_depsgraph_get()
                ev = rig.evaluated_get(dg)
                for n in ('ball_l', 'ball_r', 'foot_l', 'foot_r'):
                    lo = min(lo, (ev.matrix_world @ ev.pose.bones[n].head).z)
            dz = rest_z + margin - lo
            if abs(dz) > 3e-3:
                local = rest['pelvis'].to_3x3().inverted() @ Vector((0, 0, dz))
                for i in range(3):
                    fc = curves.get(i)
                    if fc is None:
                        continue
                    for k in fc.keyframe_points:
                        k.co.y += local[i]
                    fc.update()
            offsets[game] = round(dz, 4)
            log(f'  chao {game}: ball/pe minimo {lo:.4f} m (repouso {rest_z:.3f}), '
                f'levantado {dz * 1000:.1f} mm')
    finally:
        anim.action = None
        anim.use_nla = use_nla
    return offsets


def setup_nla(rig):
    """Deixa 6 trilhas NLA nomeadas como o jogo procura."""
    anim = rig.animation_data
    wanted = {game: source for game, source in CLIPS}
    by_action = {}
    for t in list(anim.nla_tracks):
        strip = t.strips[0] if t.strips else None
        if strip is not None:
            by_action[strip.action] = t
    keep = set()
    for game, source in CLIPS:
        action = bpy.data.actions.get(f'{rig.name}_{game}')
        track = by_action.get(action)
        if track is None:
            raise RuntimeError(f'trilha NLA perdida para {game}')
        keep.add(track)
        track.name = game
    for t in list(anim.nla_tracks):
        if t not in keep:
            anim.nla_tracks.remove(t)
    for t in anim.nla_tracks:
        t.mute = False
    for a in list(bpy.data.actions):
        if not a.name.startswith(f'{rig.name}_'):
            bpy.data.actions.remove(a)
    log(f'  NLA: {[t.name for t in anim.nla_tracks]}')


# ------------------------------------------------------------------ skin

def seg_dist(points, a, b):
    ab = b - a
    denom = ab.dot(ab)
    t = np.clip(((points - a) @ ab) / denom, 0.0, 1.0) if denom > 1e-12 else np.zeros(len(points))
    d = points - (a + t[:, None] * ab)
    return np.sqrt((d * d).sum(1)), t


def influence_field(coords, rig, spec):
    """Peso inicial por distancia a segmentos (p=8) + mascaras anatomicas."""
    names = list(DEFORM)
    head = {n: np.array(rig.data.bones[n].head_local) for n in names}
    tail = {n: np.array(rig.data.bones[n].tail_local) for n in names}
    dist, along = {}, {}
    for n in names:
        dist[n], along[n] = seg_dist(coords, head[n], tail[n])
    z = coords[:, 2]
    neck_z = rig.data.bones['neck_01'].head_local.z
    hip_z = rig.data.bones['pelvis'].head_local.z
    knee_z = rig.data.bones['thigh_l'].tail_local.z
    field = np.zeros((len(coords), len(names)))
    for j, n in enumerate(names):
        d = dist[n]
        w = 1.0 / np.power(d + 1e-4, 8)
        if n in ('hand_l', 'hand_r', 'lowerarm_l', 'lowerarm_r', 'upperarm_l', 'upperarm_r',
                 'clavicle_l', 'clavicle_r'):
            # braco nao pega torso: so acima da virilha e lateral a ela
            lateral = np.abs(coords[:, 1])
            w = w * (0.02 + 0.98 * np.clip((lateral - .045) / .06, 0, 1)) \
                * (0.05 + 0.95 * np.clip((z - hip_z + .02) / .05, 0, 1))
        elif n in ('Head',):
            w = w * np.clip((z - neck_z + .05) / .06, 0, 1)
        elif n in ('thigh_l', 'thigh_r', 'calf_l', 'calf_r'):
            w = w * (0.35 + 0.65 * np.clip((neck_z - .12 - z) / .05, 0, 1)) if False else w
        field[:, j] = w
    # prop/arma: capsulas rigidas
    for kind, entries in (('props', spec.get('props', ())), ('weapons', spec.get('weapons', ()))):
        for bone, p1, p2, radius in entries:
            a = np.array(P(p1))
            b = np.array(P(p2))
            d, t = seg_dist(coords, a, b)
            near = d < radius
            if not near.any():
                log(f'  AVISO {kind} {bone}: capsula vazia')
                continue
            target = names.index(bone)
            field[near] = 0.0
            field[near, target] = 1.0
            log(f'  {kind} {bone}: {int(near.sum())} verts rigidos (raio {radius})')
    return field, names


def smooth(field, mesh, iterations=6, lam=.5):
    """Difusao no grafo da malha soldada (nao atravessa superficie nem espaco)."""
    coords = np.empty(len(mesh.data.vertices) * 3, dtype=np.float64)
    mesh.data.vertices.foreach_get('co', coords)
    coords = coords.reshape(-1, 3)
    _, welded = np.unique(np.rint(coords * 100000).astype(np.int64), axis=0, return_inverse=True)
    count = int(welded.max()) + 1
    sizes = np.bincount(welded, minlength=count).astype(np.float64)
    edges = np.empty(len(mesh.data.edges) * 2, dtype=np.int64)
    mesh.data.edges.foreach_get('vertices', edges)
    a, b = welded[edges[::2]], welded[edges[1::2]]
    keep = a != b
    a, b = a[keep], b[keep]
    flat = np.zeros((count, field.shape[1]))
    np.add.at(flat, welded, field)
    flat /= sizes[:, None]
    deg = (np.bincount(a, minlength=count) + np.bincount(b, minlength=count)).astype(np.float64)
    deg[deg == 0] = 1
    for _ in range(iterations):
        acc = np.zeros_like(flat)
        np.add.at(acc, a, flat[b])
        np.add.at(acc, b, flat[a])
        flat = (1 - lam) * flat + lam * (acc / deg[:, None])
    return flat[welded]


def skin(mesh, rig, spec, method='distance'):
    if method == 'heat':
        bpy.ops.object.select_all(action='DESELECT')
        mesh.select_set(True)
        rig.select_set(True)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.object.parent_set(type='ARMATURE_AUTO')
        good = sum(1 for v in mesh.data.vertices if v.groups)
        log(f'  heat map: {good}/{len(mesh.data.vertices)} verts com peso')
        if good > len(mesh.data.vertices) * .999:
            return 'heat'
        log('  heat map incompleto -> distancia')
        for m in list(mesh.modifiers):
            mesh.modifiers.remove(m)
        mesh.parent = None
        for g in list(mesh.vertex_groups):
            mesh.vertex_groups.remove(g)
    coords = np.empty(len(mesh.data.vertices) * 3, dtype=np.float64)
    mesh.data.vertices.foreach_get('co', coords)
    coords = coords.reshape(-1, 3)
    field, names = influence_field(coords, rig, spec)
    field = smooth(field, mesh)
    field /= np.maximum(field.sum(1, keepdims=True), 1e-12)
    order = np.argsort(-field, axis=1, kind='stable')[:, :4]
    groups = [mesh.vertex_groups.new(name=n) for n in names]
    # pesos quantizados em 1/255 -> add em lote por nivel (rapido em malha de 100k)
    quant = np.zeros_like(field)
    for i in range(len(field)):
        idx = order[i]
        w = field[i, idx]
        w = w / w.sum()
        quant[i, idx] = np.round(w * 255) / 255
    for j, g in enumerate(groups):
        col = quant[:, j]
        for level in np.unique(col[col > 0]):
            idx = np.nonzero(col == level)[0].tolist()
            g.add(idx, float(level), 'REPLACE')
    mod = mesh.modifiers.new('Skin', 'ARMATURE')
    mod.object = rig
    mod.use_deform_preserve_volume = True
    mesh.parent = rig
    mesh.matrix_parent_inverse = rig.matrix_world.inverted()
    log(f'  skin {mesh.name}: {len(mesh.data.vertices)} verts, '
        f'{len(groups)} grupos, max 4 influencias')
    return 'distance'


# ------------------------------------------------------------------ build

def strip_suffix(name):
    return name.split('.')[0]


def build(cls, args):
    start = time.time()
    spec = SPEC[cls]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.frame_start, scene.frame_end = 0, 250

    ual = load_glb(UAL_PATH)
    rig = next(o for o in ual if o.type == 'ARMATURE')
    for o in ual:
        if o.type == 'MESH':
            bpy.data.objects.remove(o, do_unlink=True)
    rig.name = f'{cls}_rig'
    rig.data.name = f'{cls}_rig'
    rig.animation_data_create()
    clips = sample_clips(rig)

    src = SRC / ('characters/source-high' if args.source == 'high' else 'characters/source-20k')
    objs = load_glb(src / f'char_{cls}_base_lod0.glb')
    mesh = next(o for o in objs if o.type == 'MESH')
    for o in objs:
        if o.type != 'MESH':
            bpy.data.objects.remove(o, do_unlink=True)
    raw = tris(mesh)
    before, after = weld(mesh)
    bake_turn(mesh)
    mesh.name = f'{cls}_hero'
    mesh.data.name = f'{cls}_hero'
    decimate(mesh, args.hero_tris)
    hero_tris = tris(mesh)

    rest, scale = fit_rest(rig, spec)
    clip_report = rewrite_actions(rig, clips, rest, scale)
    setup_nla(rig)
    ground = ground_clamp(rig, clips, rest)

    t_skin = time.time()
    method = skin(mesh, rig, spec, args.skin)
    skin_time = round(time.time() - t_skin, 1)

    mid = None
    if 'mid' in args.lods:
        mid = mesh.copy()
        mid.data = mesh.data.copy()
        mid.name = f'{cls}_mid'
        mid.data.name = f'{cls}_mid'
        scene.collection.objects.link(mid)
        mid.parent = rig
        mid.matrix_parent_inverse = rig.matrix_world.inverted()
        # decimar depois de manter os pesos: o colapso interpola os grupos
        for m in list(mid.modifiers):
            mid.modifiers.remove(m)
        decimate(mid, args.mid_tris)
        mod = mid.modifiers.new('Skin', 'ARMATURE')
        mod.object = rig
        mod.use_deform_preserve_volume = True
        mid_tris = tris(mid)

    report = dict(cls=cls, source=args.source, raw_tris=raw, welded=after, hero_tris=hero_tris,
                  mid_tris=tris(mid) if mid else None, skin=method, skin_seconds=skin_time,
                  bones=len(rig.data.bones), scale=round(scale, 4), clips=clip_report,
                  ground=ground, files={})
    if args.export:
        out = Path(args.out) / 'champions'
        out.mkdir(parents=True, exist_ok=True)
        for lod, target, limit in (('hero', mesh, HERO_TEX), ('mid', mid, MID_TEX)):
            if target is None:
                continue
            resize_images(limit)
            path = out / f'{cls}_{lod}.glb'
            bpy.ops.object.select_all(action='DESELECT')
            rig.select_set(True)
            target.select_set(True)
            bpy.context.view_layer.objects.active = rig
            bpy.ops.export_scene.gltf(
                filepath=str(path), export_format='GLB', export_yup=True, use_selection=True,
                export_animations=True, export_animation_mode='NLA_TRACKS',
                export_anim_slide_to_zero=True, export_influence_nb=4,
                export_image_quality=88, export_apply=False,
            )
            report['files'][lod] = dict(path=str(path), kb=round(path.stat().st_size / 1024),
                                        tris=tris(target), tex=limit)
            log(f'  export {lod}: {path.name} {report["files"][lod]["kb"]} KB')
    report['seconds'] = round(time.time() - start, 1)
    log(f'{cls}: hero {hero_tris} tris, mid {report["mid_tris"]}, {report["seconds"]} s')
    return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='')
    ap.add_argument('--lods', default='hero,mid')
    ap.add_argument('--source', default='high', choices=('high', '20k'))
    ap.add_argument('--skin', default='distance', choices=('distance', 'heat'))
    ap.add_argument('--hero-tris', type=int, default=HERO_TRIS)
    ap.add_argument('--mid-tris', type=int, default=MID_TRIS)
    ap.add_argument('--out', default=str(DEFAULT_OUT))
    ap.add_argument('--no-export', dest='export', action='store_false')
    ap.add_argument('--scan', default='', help='so mede fatias e sai')
    args = ap.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    wanted = [c.strip() for c in args.only.split(',') if c.strip()] or list(CLASSES)
    reports = [build(c, args) for c in wanted]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / 'build.json').write_text(json.dumps(reports, indent=1), encoding='utf8')
    log('build.json escrito')


if __name__ == '__main__':
    main()

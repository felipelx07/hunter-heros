"""Gera a vegetação do jogo: árvores, arbustos, pedras soltas e troncos caídos.

Uso:
    blender --background --factory-startup --python gen_vegetation.py -- <out_dir>

Por que existe: os GLB de vegetação do acervo (`assets/vegetation/trees/`) são autorais de
80–320 triângulos com cores chapadas. Ao lado dos props da Tripo (10k, texturizados) eles leem
como papelão e, com o pivô no meio do tronco, metade ficava enterrada. Aqui cada peça é
construída com volume de verdade, deslocamento de ruído e o pivô no chão.

Mesmos nomes de arquivo do acervo de propósito: `world.js` escolhe a espécie pelo nome
(`arvore_betula_21`, `arbusto_41`...), então trocar o conteúdo sem trocar o nome não mexe no
mundo nem nas colisões.
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Vector, noise

OUT = None

# --------------------------------------------------------------------------- materiais


def material(name, rgb, rough=0.9, metallic=0.0):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metallic
    return mat


# Nomes + cores. O material é criado sob demanda: `read_factory_settings` limpa
# bpy.data entre espécies e uma referência guardada em módulo vira StructRNA morto.
PALETTE = {
    'BARK': ('casca', (0.196, 0.145, 0.102), 0.92),
    'BARK_BIRCH': ('casca_betula', (0.62, 0.60, 0.55), 0.88),
    'BARK_DRY': ('casca_seca', (0.29, 0.24, 0.19), 0.94),
    'LEAF': ('folha', (0.129, 0.239, 0.098), 0.85),
    'LEAF_LIGHT': ('folha_clara', (0.184, 0.318, 0.118), 0.85),
    'STONE': ('pedra', (0.38, 0.37, 0.34), 0.95),
}


def mat(key):
    name, rgb, rough = PALETTE[key]
    return material(name, rgb, rough)


# --------------------------------------------------------------------------- helpers


def new_mesh(name):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def bm_to_object(bm, name, mat):
    obj = new_mesh(name)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.materials.append(mat)
    return obj


def jitter(bm, amount, scale=1.0, seed=0):
    """Desloca cada vértice por ruído — é o que tira a cara de bloco."""
    off = Vector((seed * 7.31, seed * 3.17, seed * 5.53))
    for v in bm.verts:
        p = v.co * scale + off
        v.co += Vector((noise.noise(p), noise.noise(p + Vector((11.3, 0, 0))),
                        noise.noise(p + Vector((0, 17.7, 0))))) * amount
    bm.normal_update()


def sphere(bm_target, center, radius, subdiv=2, squash=(1, 1, 1), wobble=0.22, seed=0):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
    for v in bm.verts:
        v.co.x *= squash[0]
        v.co.y *= squash[1]
        v.co.z *= squash[2]
    jitter(bm, radius * wobble, scale=2.6 / max(0.2, radius), seed=seed)
    bmesh.ops.translate(bm, verts=bm.verts, vec=center)
    tmp = bpy.data.meshes.new('tmp')
    bm.to_mesh(tmp)
    bm.free()
    bm_target.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)


def tube(bm_target, start, end, r0, r1, segments=10, rings=4, bend=0.0, seed=0, taper_noise=0.0):
    """Cilindro cônico entre dois pontos, com anéis para poder entortar e ruidar."""
    bm = bmesh.new()
    d = (Vector(end) - Vector(start))
    length = d.length
    axis = d.normalized() if length > 1e-6 else Vector((0, 0, 1))
    up = Vector((0, 0, 1)) if abs(axis.z) < 0.95 else Vector((1, 0, 0))
    side = axis.cross(up).normalized()
    up2 = side.cross(axis).normalized()
    rings_verts = []
    for i in range(rings + 1):
        t = i / rings
        r = r0 * (1 - t) + r1 * t
        center = Vector(start) + d * t
        if bend:
            center += side * math.sin(t * math.pi) * bend
        ring = []
        for s in range(segments):
            a = 2 * math.pi * s / segments
            co = center + (side * math.cos(a) + up2 * math.sin(a)) * r
            if taper_noise:
                co += (side * math.cos(a) + up2 * math.sin(a)) * noise.noise(co * 3.1 + Vector((seed, 0, 0))) * taper_noise
            ring.append(bm.verts.new(co))
        rings_verts.append(ring)
    for i in range(rings):
        for s in range(segments):
            a = rings_verts[i][s]
            b = rings_verts[i][(s + 1) % segments]
            c = rings_verts[i + 1][(s + 1) % segments]
            e = rings_verts[i + 1][s]
            bm.faces.new((a, b, c, e))
    bm.faces.new(tuple(reversed(rings_verts[0])))
    bm.faces.new(tuple(rings_verts[-1]))
    bm.normal_update()
    tmp = bpy.data.meshes.new('tmp')
    bm.to_mesh(tmp)
    bm.free()
    bm_target.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)


def finish(parts):
    """Junta as partes por join (preserva material por face), solda e assenta no chão.

    O `bmesh.from_mesh` em laço descartava os índices de material e a malha saía sem
    material nenhum; `object.join` mantém as fatias e ainda deixa o shade smooth.
    """
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.select_set(True)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-4)
    low = min(v.co.z for v in bm.verts)
    bmesh.ops.translate(bm, verts=list(bm.verts), vec=Vector((0, 0, -low)))
    bm.to_mesh(obj.data)
    bm.free()

    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(46))
    except Exception:
        bpy.ops.object.shade_smooth()
    return obj


def with_material(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return obj


def export(obj, path, name):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    obj.name = name
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_yup=True,
        export_apply=True, export_image_quality=88,
    )
    print(f'[veg] {name}: {len(obj.data.polygons)} faces', flush=True)


# --------------------------------------------------------------------------- espécies


def birch(seed, height=6.0):
    rnd = random.Random(seed)
    parts = []
    trunk = bpy.data.meshes.new('t')
    bm = bmesh.new()
    tube(bm, (0, 0, 0), (0.06, 0.02, height * 0.72), 0.115, 0.045, segments=10, rings=7,
         bend=0.09, seed=seed, taper_noise=0.006)
    bm.to_mesh(trunk)
    bm.free()
    obj = bpy.data.objects.new('trunk', trunk)
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('BARK_BIRCH'))
    parts.append(obj)

    crown = bpy.data.meshes.new('c')
    bm = bmesh.new()
    # copa de bétula: bolhas pequenas e altas, não um balão único
    for i in range(7):
        a = i * 2.399 + rnd.random() * 0.3
        r = 0.32 + rnd.random() * 0.45
        cz = height * (0.58 + rnd.random() * 0.34)
        sphere(bm, (math.cos(a) * r, math.sin(a) * r, cz), 0.36 + rnd.random() * 0.24,
               subdiv=3, squash=(1, 1, 1.18), wobble=0.34, seed=seed + i)
    bm.to_mesh(crown)
    bm.free()
    leaf = bpy.data.objects.new('crown', crown)
    bpy.context.collection.objects.link(leaf)
    with_material(leaf, mat('LEAF_LIGHT'))
    parts.append(leaf)
    return finish(parts)


def oak(seed, height=5.4):
    rnd = random.Random(seed)
    parts = []
    trunk = bpy.data.meshes.new('t')
    bm = bmesh.new()
    tube(bm, (0, 0, 0), (0.1, -0.05, height * 0.5), 0.24, 0.12, segments=12, rings=7,
         bend=0.13, seed=seed, taper_noise=0.012)
    # galhos principais saindo do tronco
    for i in range(4):
        a = i * 1.57 + rnd.random() * 0.5
        base = (0.05, -0.02, height * (0.34 + 0.05 * i))
        tip = (math.cos(a) * 0.85, math.sin(a) * 0.85, height * (0.52 + 0.08 * i))
        tube(bm, base, tip, 0.085, 0.028, segments=7, rings=3, seed=seed + i)
    bm.to_mesh(trunk)
    bm.free()
    obj = bpy.data.objects.new('trunk', trunk)
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('BARK'))
    parts.append(obj)

    crown = bpy.data.meshes.new('c')
    bm = bmesh.new()
    for i in range(9):
        a = i * 2.399 + rnd.random() * 0.4
        r = 0.35 + rnd.random() * 0.75
        cz = height * (0.52 + rnd.random() * 0.36)
        sphere(bm, (math.cos(a) * r, math.sin(a) * r, cz), 0.5 + rnd.random() * 0.35,
               subdiv=3, squash=(1.1, 1.1, 0.82), wobble=0.32, seed=seed + 40 + i)
    bm.to_mesh(crown)
    bm.free()
    leaf = bpy.data.objects.new('crown', crown)
    bpy.context.collection.objects.link(leaf)
    with_material(leaf, mat('LEAF'))
    parts.append(leaf)
    return finish(parts)


def dead_tree(seed, height=4.6):
    rnd = random.Random(seed)
    parts = []
    trunk = bpy.data.meshes.new('t')
    bm = bmesh.new()
    tube(bm, (0, 0, 0), (0.12, 0.05, height * 0.62), 0.13, 0.05, segments=8, rings=6,
         bend=0.16, seed=seed, taper_noise=0.01)
    for i in range(5):
        a = i * 1.9 + rnd.random() * 0.6
        z0 = height * (0.3 + rnd.random() * 0.3)
        base = (0.06, 0.02, z0)
        tip = (math.cos(a) * (0.5 + rnd.random() * 0.5), math.sin(a) * (0.5 + rnd.random() * 0.5),
               z0 + 0.8 + rnd.random() * 0.9)
        tube(bm, base, tip, 0.05, 0.012, segments=6, rings=3, seed=seed + i)
    bm.to_mesh(trunk)
    bm.free()
    obj = bpy.data.objects.new('trunk', trunk)
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('BARK_DRY'))
    parts.append(obj)
    return finish(parts)


def bush(seed, radius=0.75, blobs=7):
    rnd = random.Random(seed)
    crown = bpy.data.meshes.new('c')
    bm = bmesh.new()
    for i in range(blobs):
        a = i * 2.399 + rnd.random() * 0.5
        r = rnd.random() * radius * 0.55
        z = radius * (0.35 + rnd.random() * 0.5)
        sphere(bm, (math.cos(a) * r, math.sin(a) * r, z), radius * (0.42 + rnd.random() * 0.26),
               subdiv=3, squash=(1.0, 1.0, 0.85), wobble=0.36, seed=seed + i)
    bm.to_mesh(crown)
    bm.free()
    obj = bpy.data.objects.new('bush', crown)
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('LEAF'))
    return finish([obj])


def loose_rock(seed, radius=0.7):
    rnd = random.Random(seed)
    bm = bmesh.new()
    sphere(bm, (0, 0, 0), radius, subdiv=4, squash=(1.15, 0.9, 0.7), wobble=0.55, seed=seed)
    # aplaina a base: pedra solta fica assentada, não equilibrada numa ponta
    for v in bm.verts:
        if v.co.z < -radius * 0.25:
            v.co.z = -radius * 0.25 + (v.co.z + radius * 0.25) * 0.12
    obj = bpy.data.objects.new('rock', bpy.data.meshes.new('rock'))
    bm.to_mesh(obj.data)
    bm.free()
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('STONE'))
    return finish([obj])


def fallen_log(seed, length=4.2):
    bm = bmesh.new()
    tube(bm, (0, 0, 0.28), (length, 0.12, 0.26), 0.3, 0.22, segments=18, rings=16,
         bend=0.14, seed=seed, taper_noise=0.022)
    # tocos de galho quebrado e uma raiz na ponta: é o que dá leitura de tronco caído
    rnd = random.Random(seed)
    for i in range(4):
        t = 0.2 + i * 0.2
        base = (length * t, 0.08 * (i % 2), 0.3)
        tip = (base[0] + rnd.uniform(-0.3, 0.3), base[1] + rnd.uniform(-0.5, 0.5), 0.3 + rnd.uniform(0.2, 0.6))
        tube(bm, base, tip, 0.07, 0.02, segments=8, rings=3, seed=seed + i)
    for i in range(5):
        a = i * 1.26 + rnd.random()
        tube(bm, (length * 0.98, 0.06, 0.26),
             (length * 1.02 + math.cos(a) * 0.28, math.sin(a) * 0.28, 0.12 + rnd.random() * 0.18),
             0.075, 0.02, segments=7, rings=3, seed=seed + 20 + i)
    obj = bpy.data.objects.new('log', bpy.data.meshes.new('log'))
    bm.to_mesh(obj.data)
    bm.free()
    bpy.context.collection.objects.link(obj)
    with_material(obj, mat('BARK'))
    out = finish([obj])
    # tronco caído: encosta no chão sem afundar (o eixo está em z≈0,27)
    return out


SPECIES = {
    'arvore_betula_21': lambda: birch(21, 6.0),
    'arvore_betula_22': lambda: birch(22, 5.4),
    'arvore_betula_23': lambda: birch(23, 4.8),
    'arvore_carvalho_11': lambda: oak(11, 5.6),
    'arvore_carvalho_12': lambda: oak(12, 6.2),
    'arvore_carvalho_13': lambda: oak(13, 5.0),
    'arvore_seca_31': lambda: dead_tree(31, 4.8),
    'arvore_seca_32': lambda: dead_tree(32, 4.2),
    'arbusto_41': lambda: bush(41, 0.78, 7),
    'arbusto_42': lambda: bush(42, 0.95, 8),
    'arbusto_43': lambda: bush(43, 0.62, 6),
    'rocha_51': lambda: loose_rock(51, 0.62),
    'rocha_52': lambda: loose_rock(52, 0.85),
    'rocha_53': lambda: loose_rock(53, 0.72),
    'tronco_caido_61': lambda: fallen_log(61, 4.2),
    'tronco_caido_62': lambda: fallen_log(62, 3.6),
}

# Decisão 0028: piso de 20.000 triângulos por peça. A subdivisão suavizada é o caminho
# honesto para chegar lá — ela arredonda silhueta e casca de verdade, em vez de encher a
# malha de triângulo sem detalhe. O pipeline assenta no alvo com o decimador depois.
TRI_FLOOR = 20000


def tri_count(obj):
    return sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)


def smooth_to_floor(obj, floor=TRI_FLOOR, max_levels=4):
    level = 0
    while tri_count(obj) < floor and level < max_levels:
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        modifier = obj.modifiers.new(name=f'floor{level}', type='SUBSURF')
        modifier.levels = 1
        modifier.render_levels = 1
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        level += 1
    bpy.ops.object.shade_smooth()
    return obj


def main():
    global OUT
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    OUT = args[0] if args else '.'
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for name, builder in SPECIES.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        obj = builder()
        before = tri_count(obj)
        smooth_to_floor(obj)
        faces = len(obj.data.polygons)
        total += faces
        print(f'[veg] {name}: {before} -> {tri_count(obj)} tris', flush=True)
        export(obj, os.path.join(OUT, f'{name}.glb'), name)
    print(f'[veg] total {total} faces em {len(SPECIES)} peças', flush=True)


if __name__ == '__main__':
    main()

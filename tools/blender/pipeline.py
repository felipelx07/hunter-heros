"""Build LOD0 game assets. Run with Blender --background --python-exit-code 1 --python this file.

Raw GLBs and provenance go into public/assets/.asset-build; the Node build
validates and publishes them. Standalone runs publish through the same Node step.
"""
import argparse
import bmesh
import json
from math import pi
from pathlib import Path
import subprocess
import sys

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Vector
import numpy as np

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from local_rig import attach_rig  # noqa: E402

ROOT = HERE.parents[2]
SRC = ROOT / 'assets'
STAGE = ROOT / 'v2/public/assets/.asset-build'
CLASSES = ('vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino')
LOCAL = {'lanceiro', 'assassino'}
# Blender Z-up, targets face -Y (= glTF +Z). Champion direction confirmed from
# the face in the original rest meshes; fauna direction from the head chain.
FAUNA_TURNS = {'wolf': pi, 'lizard': pi, 'tiger': 0, 'bear': -pi / 2, 'dragon': pi}
# Weld distance per prop. 1e-5 merges only the duplicated seam vertices; a double-walled
# shell (the Cornucópia) needs 1 mm so the collapse can pass through the merged surface.
WELD_DIST = {'objetivo_cornucopia': 1e-3}
WELD_DIST_POST = 4e-4


def jobs():
    for name in CLASSES:
        source = (f'source-20k/char_{name}_base_lod0' if name in LOCAL
                  else f'motion/char_{name}_motion')
        # far LOD (o hero 100k e o mid 24k saem de tools/blender/champions.py)
        yield 'champions', name, f'characters/{source}.glb', -pi / 2, 5000, 1024
    # Decisão 0028: piso de 20k por animal. A origem Tripo já tem 19,2–19,7k; o alvo
    # 20.000 acima da fonte faz o decimador retornar cedo e o asset sai na densidade nativa.
    for name, yaw in FAUNA_TURNS.items():
        yield 'fauna', name, f'fauna/in-game/fauna_{name}.glb', yaw, 20000, 1024
    yield 'fauna', 'plant', 'fauna/in-game/fauna_planta_venenosa.glb', 0, 2304, 1024
    # Decisão 0028: props saem na densidade da origem `optimized-20k` (20.000 tris),
    # sem decimar. A instância é problema de LOD/culling em runtime, não de asset.
    for p in sorted((SRC / 'props/optimized-20k').glob('*_lod0.glb')):
        yield 'props', p.stem.removesuffix('_lod0'), p.relative_to(SRC).as_posix(), 0, 20000, 1024
    # A vegetação autoral (80–320 tris, cor chapada) foi substituída por peças geradas
    # em gen_vegetation.py com os mesmos nomes: o mundo escolhe a espécie pelo nome.
    generated = SRC / 'vegetation/generated'
    # Decisão 0028: piso de 20k por peça de vegetação. gen_vegetation gera em detalhe
    # alto (30–50k) e o decimador assenta no alvo, preservando silhueta e volume.
    budget = {'arvore': 20000, 'arbusto': 20000, 'rocha_': 20000, 'tronco_caido': 20000}
    for p in sorted((*SRC.glob('vegetation/trees/*.glb'), *SRC.glob('vegetation/*_copa.glb'))):
        generated_path = generated / p.name
        source = generated_path if generated_path.exists() else p
        target = None
        if p.stem.endswith('_copa'):
            target = 20000
        elif generated_path.exists():
            for prefix, value in budget.items():
                if p.stem.startswith(prefix):
                    target = value
                    break
        yield 'vegetation', p.stem, source.relative_to(SRC).as_posix(), 0, target, 1024


def load(path):
    before = set(bpy.data.objects)
    result = bpy.ops.import_scene.gltf(filepath=str(path), disable_bone_shape=True)
    if result != {'FINISHED'}:
        raise RuntimeError(f'Import failed: {path}')
    return [o for o in bpy.context.scene.objects if o not in before]


def activate(mesh):
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh


def tris(mesh):
    mesh.data.calc_loop_triangles()
    return len(mesh.data.loop_triangles)


def weld(mesh, dist=1e-5):
    """Merge vertices by distance so the decimator sees a surface, not loose faces.

    glTF splits vertices per UV/normal seam; without a weld, a collapse pass turns
    every seam into a hole and the prop reads as shards. Safe only on unrigged meshes.
    """
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    before = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(mesh.data)
    bm.free()
    mesh.data.update()
    print(f'  weld {mesh.name}: {before} -> {len(mesh.data.vertices)} verts', flush=True)


def decimate(mesh, target):
    count = tris(mesh)
    if target is None or count <= target:
        return
    # A welded surface can stall a single collapse pass (non-manifold junctions);
    # iterate until the budget is met or the mesh stops shrinking.
    for attempt in range(4):
        current = tris(mesh)
        if current <= target * 1.01:
            break
        activate(mesh)
        mod = mesh.modifiers.new('LOD0 surface collapse', 'DECIMATE')
        mod.ratio = target / current
        mod.use_collapse_triangulate = True
        # Collapse in bind space before the deform modifier, preserving the rig.
        mesh.modifiers.move(len(mesh.modifiers) - 1, 0)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        print(f'  decimate pass {attempt + 1} {mesh.name}: {current} -> {tris(mesh)}', flush=True)
        if tris(mesh) >= current:
            break
    if tris(mesh) > target * 1.05:
        # Hollow shells (double-sided interiors) weld into non-manifold junctions that a
        # collapse cannot pass through. A planar dissolve still removes flat redundancy.
        activate(mesh)
        planar = mesh.modifiers.new('LOD0 planar dissolve', 'DECIMATE')
        planar.decimate_type = 'DISSOLVE'
        planar.angle_limit = 0.035
        bpy.ops.object.modifier_apply(modifier=planar.name)
        tri = mesh.modifiers.new('LOD0 triangulate', 'TRIANGULATE')
        bpy.ops.object.modifier_apply(modifier=tri.name)
        print(f'  decimate planar fallback {mesh.name}: -> {tris(mesh)}', flush=True)
    if not .78 * target <= tris(mesh) <= target * 2.1:
        raise RuntimeError(f'Decimator could not meet budget: {mesh.name} ({tris(mesh)})')
    if tris(mesh) > target * 1.05:
        print(f'  AVISO {mesh.name}: {tris(mesh)} tris acima do alvo {target} '
              '(shell não-manifold; superfície contínua vale mais que orçamento)', flush=True)


def normalize(objects, mesh, name, yaw):
    # Sources already use metre-sized geometry. Preserve dimensions and the
    # authored XZ origin; move only the ground contact point and facing.
    bpy.context.view_layer.update()
    used = {i for polygon in mesh.data.polygons for i in polygon.vertices}
    ground = min((mesh.matrix_world @ mesh.data.vertices[i].co).z for i in used)
    basis = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(basis)
    for obj in objects:
        if obj.parent not in objects:
            matrix = obj.matrix_world.copy()
            obj.parent = basis
            obj.matrix_basis = matrix
    basis.rotation_euler.z = yaw
    basis.location.z = -ground
    bpy.context.view_layer.update()
    print(f'  source ground={ground:.6f} m; yaw={yaw * 180 / pi:.0f} deg', flush=True)


def root_tracks(rig, *, fauna):
    """Project joint translation onto world vertical, in its rest basis.

    Keep local pose rotations and vertical bob/fall. No root XZ translation
    or keyed scene-node transforms. This acts on source keys, not the scene
    position applied by gameplay.
    """
    anim = rig.animation_data
    if not anim:
        raise RuntimeError(f'Missing clips: {rig.name}')
    roots = [b for b in rig.pose.bones if b.parent is None or b.name == 'tripo::Root']
    for track in anim.nla_tracks:
        if fauna:
            track.name = 'Walk'
        for strip in track.strips:
            bag = action_get_channelbag_for_slot(strip.action, strip.action_slot)
            if bag is None:
                raise RuntimeError(f'Missing channel bag for {track.name}')
            for curve in list(bag.fcurves):
                if not curve.data_path.startswith('pose.bones['):
                    bag.fcurves.remove(curve)
            by_path = {(f.data_path, f.array_index): f for f in bag.fcurves}
            for bone in roots:
                path = bone.path_from_id('location')
                curves = [by_path.get((path, i)) for i in range(3)]
                frames = sorted({k.co.x for f in curves if f for k in f.keyframe_points})
                if not frames:
                    continue
                basis = rig.matrix_world.to_3x3() @ bone.bone.matrix_local.to_3x3()
                inverse = basis.inverted()
                values = []
                for frame in frames:
                    loc = [f.evaluate(frame) if f else 0 for f in curves]
                    vertical = (basis @ Vector(loc)).z
                    values.append(inverse @ Vector((0, 0, vertical)))
                for i, fcurve in enumerate(curves):
                    if fcurve is not None:
                        bag.fcurves.remove(fcurve)
                    if any(abs(v[i]) > 1e-8 for v in values):
                        fc = bag.fcurves.new(path, index=i)
                        fc.keyframe_points.add(len(frames))
                        for key, frame, v in zip(fc.keyframe_points, frames, values):
                            key.co = frame, v[i]
                            key.interpolation = 'LINEAR'
                        fc.update()


def refine_weights(mesh, rig, smooth=False, local=False):
    """Diffuse on the mesh graph around shoulder and hip, including UV seams.

    Smooth only through edges/coincident seam vertices, not across arbitrary
    surfaces in space. Leave lower limbs, lance and outer silhouette bindings
    outside those regions unchanged except for weight normalization.
    """
    groups = {g.index for g in mesh.vertex_groups if g.name in rig.data.bones}
    weights = np.zeros((len(mesh.data.vertices), len(mesh.vertex_groups)), dtype=np.float64)
    for v in mesh.data.vertices:
        for g in v.groups:
            if g.group in groups:
                weights[v.index, g.group] = g.weight
    sums = weights.sum(axis=1)
    if not groups or np.any(sums <= 0):
        raise RuntimeError(f'Unbound vertices: {mesh.name}: {int(np.count_nonzero(sums <= 0))}')
    weights /= sums[:, None]
    affected = 0
    if smooth:
        coords = np.array([tuple(v.co) for v in mesh.data.vertices])
        _, welded = np.unique(np.rint(coords * 100000).astype(int), axis=0, return_inverse=True)
        neighbors = [set() for _ in range(int(welded.max()) + 1)]
        for edge in mesh.data.edges:
            a, b = (int(welded[i]) for i in edge.vertices)
            if a != b:
                neighbors[a].add(b)
                neighbors[b].add(a)
        sizes = np.bincount(welded)
        field = np.zeros((len(sizes), weights.shape[1]))
        np.add.at(field, welded, weights)
        field /= sizes[:, None]
        z = coords[:, 2]
        depth, lateral = np.abs(coords[:, 0]), np.abs(coords[:, 1])
        height = z.max() - z.min()
        z = (z - z.min()) / height
        hip = np.clip(1 - abs(z - .49) / .15, 0, 1)
        shoulder = np.clip(1 - abs(z - (.75 if local else .77)) / .16, 0, 1)
        # Avoid spreading limb weights into a protruding weapon or cloak.
        strength = .52 * np.maximum(hip, shoulder) * (lateral < .225) * (depth < .14)
        for _ in range(4):
            avg = np.array([field[sorted(n)].mean(axis=0) if n else field[i]
                            for i, n in enumerate(neighbors)])
            weights += strength[:, None] * (avg[welded] - weights)
            field[:] = 0
            np.add.at(field, welded, weights)
            field /= sizes[:, None]
        affected = int(np.count_nonzero(strength))
    top = np.argsort(-weights, axis=1, kind='stable')[:, :4]
    for g in mesh.vertex_groups:
        g.remove(range(len(weights)))
    for i, inds in enumerate(top):
        inds = [j for j in inds if weights[i, j] >= 1e-5]
        total = weights[i, inds].sum()
        for j in inds:
            mesh.vertex_groups[int(j)].add([i], float(weights[i, j] / total), 'REPLACE')
    print(f'  weights: {len(weights)} verts, {affected} in smoothing regions, max 4 influences', flush=True)


def plant_materials(mesh):
    # Keep the original stem/leaves/fruit colors and geometry; combine the
    # foliage via vertex colors and the purple fruit into a shared glow slot.
    src = list(mesh.data.materials)
    colors = mesh.data.color_attributes.new(name='COLOR_0', type='FLOAT_COLOR', domain='CORNER')
    fruit = []
    for p in mesh.data.polygons:
        mat = src[p.material_index]
        color = mat.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value
        is_fruit = mat.name.startswith('fruto')
        fruit.append(is_fruit)
        for i in p.loop_indices:
            colors.data[i].color = (1, 1, 1, 1) if is_fruit else color
    foliage = next(m for m in src if m.name.startswith('folha')).copy()
    foliage.name = 'Foliage'
    nodes = foliage.node_tree.nodes
    vertex = nodes.new('ShaderNodeVertexColor')
    vertex.layer_name = colors.name
    foliage.node_tree.links.new(vertex.outputs['Color'], nodes.get('Principled BSDF').inputs['Base Color'])
    glow = next(m for m in src if m.name.startswith('fruto')).copy()
    glow.name = 'Glow'
    bsdf = glow.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Emission Color'].default_value = bsdf.inputs['Base Color'].default_value
    bsdf.inputs['Emission Strength'].default_value = .38
    mesh.data.materials.clear()
    mesh.data.materials.append(foliage)
    mesh.data.materials.append(glow)
    for p, use_glow in zip(mesh.data.polygons, fruit):
        p.material_index = int(use_glow)


def resize_images(limit):
    for image in bpy.data.images:
        width, height = image.size
        if max(width, height) <= limit or not min(width, height) or not image.users:
            continue
        factor = limit / max(width, height)
        size = (max(1, round(width * factor)), max(1, round(height * factor)))
        print(f'  resize {image.name}: {width}x{height} -> {size[0]}x{size[1]}', flush=True)
        # Imported images are packed in RAM. Mark changed pixels for exporter
        # encoding, never save back to the source or reuse the old packed bytes.
        image.scale(*size)


def build(group, name, source, yaw, target, texture_limit):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 30
    objects = load(SRC / source)
    mesh, = [o for o in objects if o.type == 'MESH']
    rig = next((o for o in objects if o.type == 'ARMATURE'), None)
    before = tris(mesh)
    if rig is None and group in ('props', 'vegetation'):
        weld(mesh, WELD_DIST.get(name, 1e-5))
    decimate(mesh, target)
    if rig is None and group in ('props', 'vegetation'):
        # Post-collapse stitch: the collapse leaves seam vertices unshared, which reads as
        # confetti at 0.5 mm. 0.4 mm only joins vertices that are visually coincident.
        weld(mesh, WELD_DIST_POST)
        mesh.data.calc_loop_triangles()
    normalize(objects, mesh, name, yaw)
    if group == 'champions' and name in LOCAL:
        donor_objects = load(SRC / 'characters/motion/char_vanguarda_motion.glb')
        donor = next(o for o in donor_objects if o.type == 'ARMATURE')
        rig = attach_rig(mesh, name, donor)
        mesh_world = mesh.matrix_world.copy()
        mesh.parent = rig
        mesh.matrix_world = mesh_world
        for obj in donor_objects:
            bpy.data.objects.remove(obj, do_unlink=True)
    if rig:
        root_tracks(rig, fauna=group == 'fauna')
        refine_weights(mesh, rig, smooth=group == 'champions', local=name in LOCAL)
    if name == 'plant':
        plant_materials(mesh)
    resize_images(texture_limit)
    path = STAGE / group / f'{name}.glb'
    path.parent.mkdir(parents=True, exist_ok=True)
    result = bpy.ops.export_scene.gltf(
        filepath=str(path), export_format='GLB', export_yup=True,
        export_animations=True, export_animation_mode='NLA_TRACKS',
        export_anim_slide_to_zero=True, export_influence_nb=4,
        export_image_quality=88,
    )
    if result != {'FINISHED'}:
        raise RuntimeError(f'Export failed: {path}')
    print(f'[Blender] {group}/{name}: {before} -> {tris(mesh)} tris', flush=True)
    return dict(group=group, name=name, source=f'assets/{source}', textureLimit=texture_limit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage-only', action='store_true', help='Do not invoke the Node publish step')
    parser.add_argument('--only', default='', help='Comma-separated groups to rebuild (props, vegetation, ...)')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    wanted = {g.strip() for g in args.only.split(',') if g.strip()}
    inventory = [build(*job) for job in jobs()
                 if not wanted or job[0] in wanted or f'{job[0]}/{job[1]}' in wanted]
    # O inventário vive fora do stage (que é apagado no publish): um run parcial
    # precisa somar ao inventário anterior, senão o manifest fica incompleto e o
    # build-assets recusa a contagem.
    JOBS = HERE.parent.parent / 'public/assets/.jobs.json'
    if wanted and JOBS.exists():
        merged = {f"{j['group']}/{j['name']}": j for j in json.loads(JOBS.read_text(encoding='utf8'))}
        for job in inventory:
            merged[f"{job['group']}/{job['name']}"] = job
        inventory = list(merged.values())
    (STAGE / 'jobs.json').write_text(json.dumps(inventory, indent=2), encoding='utf8')
    JOBS.write_text(json.dumps(inventory, indent=2), encoding='utf8')
    if not args.stage_only:
        subprocess.run(['node', str(HERE.parent / 'build-assets.mjs'), '--from-blender'], cwd=ROOT, check=True)


if __name__ == '__main__':
    main()

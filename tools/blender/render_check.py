"""Renderiza quadros de um GLB animado para inspecao visual.

    blender --background --python-exit-code 1 --python render_check.py -- <glb> <outdir> \
        [--clip Walk] [--frames 0,5,10] [--views side,front,three] [--skeleton] \
        [--res 700x800] [--samples 16]
"""
import argparse
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
ap = argparse.ArgumentParser()
ap.add_argument('glb')
ap.add_argument('out')
ap.add_argument('--clip', default='')
ap.add_argument('--frames', default='0')
ap.add_argument('--views', default='side')
ap.add_argument('--skeleton', action='store_true')
ap.add_argument('--res', default='700x800')
ap.add_argument('--samples', type=int, default=16)
ap.add_argument('--alpha', type=float, default=0.0)
ap.add_argument('--tag', default='')
args = ap.parse_args(argv)
out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=args.glb)
rig = next(o for o in scene.objects if o.type == 'ARMATURE')
mesh = next(o for o in scene.objects if o.type == 'MESH')

scene.render.engine = 'CYCLES'
scene.cycles.samples = args.samples
scene.cycles.use_denoising = False
w, h = (int(x) for x in args.res.split('x'))
scene.render.resolution_x, scene.render.resolution_y = w, h
world = bpy.data.worlds.new('w')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (0.62, 0.66, 0.72, 1)
world.node_tree.nodes['Background'].inputs[1].default_value = 1.2
scene.world = world
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy = 3.2
sun.rotation_euler = (0.85, 0.15, 0.45)
scene.collection.objects.link(sun)
fill = bpy.data.objects.new('fill', bpy.data.lights.new('fill', 'AREA'))
fill.data.energy = 60
fill.data.size = 3
fill.location = (2.2, -1.6, 1.6)
fill.rotation_euler = (1.15, 0.2, 2.3)
scene.collection.objects.link(fill)

# chao
floor = bpy.data.meshes.new('floor')
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=6)
bm.to_mesh(floor)
bm.free()
fobj = bpy.data.objects.new('floor', floor)
scene.collection.objects.link(fobj)
fmat = bpy.data.materials.new('floormat')
fmat.use_nodes = True
bsdf = fmat.node_tree.nodes['Principled BSDF']
bsdf.inputs['Base Color'].default_value = (0.30, 0.32, 0.34, 1)
bsdf.inputs['Roughness'].default_value = .95
floor.materials.append(fmat)

if args.alpha:
    for mat in mesh.data.materials:
        mat.blend_method = 'BLEND'
        for node in mat.node_tree.nodes:
            if node.type == 'BSDF_PRINCIPLED':
                node.inputs['Alpha'].default_value = args.alpha

# esqueleto
if args.skeleton:
    bones = bpy.data.armatures[rig.data.name].bones
    mat = bpy.data.materials.new('bone')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (1, 0.25, 0.05, 1)
    bsdf.inputs['Emission Color'].default_value = (1, 0.3, 0.05, 1)
    bsdf.inputs['Emission Strength'].default_value = 1.5
    for b in bones:
        if not any(k in b.name for k in ('pelvis', 'spine', 'neck', 'Head', 'clavicle', 'upperarm',
                                         'lowerarm', 'hand_', 'thigh', 'calf', 'foot', 'ball')) or \
                any(k in b.name for k in ('index', 'middle', 'pinky', 'ring', 'thumb')):
            continue
        a = rig.matrix_world @ b.head_local
        c = rig.matrix_world @ b.tail_local
        d = c - a
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=.006, radius2=.006, depth=d.length)
        m = bpy.data.meshes.new('b')
        bm.to_mesh(m)
        bm.free()
        o = bpy.data.objects.new('b', m)
        scene.collection.objects.link(o)
        o.location = (a + c) / 2
        o.rotation_mode = 'QUATERNION'
        o.rotation_quaternion = d.to_track_quat('Z', 'Y')
        m.materials.append(mat)

cam_data = bpy.data.cameras.new('cam')
cam_data.lens = 58
cam = bpy.data.objects.new('cam', cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
VIEWS = {
    'side': ((3.2, 0.15, .62), (1.49, 0, 1.5708)),
    'side_l': ((-3.2, 0.15, .62), (1.49, 0, -1.5708)),
    'front': ((0, -3.2, .62), (1.49, 0, 0)),
    'three': ((2.3, -2.4, 1.05), (1.30, 0, .76)),
}

if args.clip:
    for t in rig.animation_data.nla_tracks:
        t.mute = t.name != args.clip
frames = [float(x) for x in args.frames.split(',') if x.strip()]
for f in frames:
    scene.frame_set(int(f), subframe=f - int(f))
    for view in args.views.split(','):
        cam.location, cam.rotation_euler = VIEWS[view]
        tag = f'_{args.tag}' if args.tag else ''
        scene.render.filepath = str(out / f'{args.clip or "rest"}{tag}_f{f:05.1f}_{view}.png')
        bpy.ops.render.render(write_still=True)
        print('RENDER', scene.render.filepath, flush=True)
print('RENDER OK')

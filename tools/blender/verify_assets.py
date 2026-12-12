"""Reimport published animated GLBs and verify deformation, skin and root motion."""
import json
from pathlib import Path

import bpy
import numpy as np

OUT = Path(__file__).resolve().parents[2] / 'public/assets'


def vertices(mesh):
    evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    coords = np.empty(len(evaluated.data.vertices) * 3, dtype=np.float32)
    evaluated.data.vertices.foreach_get('co', coords)
    return coords.reshape(-1, 3)


def verify(entry):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 30
    name = entry['file'].removeprefix('/assets/')
    result = bpy.ops.import_scene.gltf(filepath=str(OUT / name), disable_bone_shape=True)
    assert result == {'FINISHED'}, name
    rig, = [o for o in scene.objects if o.type == 'ARMATURE']
    mesh, = [o for o in scene.objects if o.type == 'MESH']
    assert len(rig.data.bones) == entry['bones'], name
    assert any(mod.type == 'ARMATURE' and mod.object == rig for mod in mesh.modifiers), name
    for v in mesh.data.vertices:
        weights = [g.weight for g in v.groups if g.weight > 0]
        assert 1 <= len(weights) <= 4 and abs(sum(weights) - 1) < 1e-5, (name, v.index, weights)
    rig.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    floor = min((mesh.matrix_world @ v.co).z for v in mesh.data.vertices)
    assert abs(floor) < .001, (name, floor)
    rig.data.pose_position = 'POSE'
    tracks = rig.animation_data.nla_tracks
    assert sorted(t.name for t in tracks) == entry['clips'], name
    roots = [b for b in rig.pose.bones if b.parent is None or b.name == 'tripo::Root']
    max_drift = 0.0
    for track in tracks:
        track.mute = True
    for track in tracks:
        track.mute = False
        strip, = track.strips
        scene.frame_set(int(strip.frame_start))
        start = vertices(mesh)
        movement = 0.0
        for f in range(int(strip.frame_start), int(strip.frame_end) + 1):
            scene.frame_set(f)
            movement = max(movement, float(np.linalg.norm(vertices(mesh) - start, axis=1).max()))
            for bone in roots:
                basis = rig.matrix_world.to_3x3() @ bone.bone.matrix_local.to_3x3()
                delta = basis @ bone.location
                max_drift = max(max_drift, abs(delta.x), abs(delta.y))
        assert movement > .001, (name, track.name, movement)
        track.mute = True
    assert max_drift < 1e-4, (name, 'root motion', max_drift)
    print(f'[verify] {name}: {len(tracks)} clipes deformam a malha, base={floor:.7f} m, deriva máxima={max_drift:.7f} m', flush=True)


if __name__ == '__main__':
    manifest = json.loads((OUT / 'manifest.json').read_text(encoding='utf8'))
    for group in ('champions', 'fauna'):
        for entry in manifest[group].values():
            verify(entry)

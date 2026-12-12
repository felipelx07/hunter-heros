"""Local skinning and motion transfer for the two unrigged source-20k champions.

Call attach_rig after decimation, before any weight smoothing or export. The
mesh data must retain the native Blender import coordinates (+X facing, Z up);
normalize with a -90 degree Z rotation on the common parent, not on vertices.
The donor is the armature from Blender's default glTF import of Vanguarda's
motion GLB, with its six actions in NLA tracks. Import the donor at the final
scene FPS. Neither the donor nor any on-disk asset is modified.
"""

from math import floor, pi

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Matrix, Quaternion, Vector
import numpy as np


CLIPS = ('Idle', 'Walk', 'Run', 'Attack', 'Hit', 'Death')
# Native mesh-space anatomical landmarks (metres). x is depth, y is lateral.
# Each arm/leg lists joint centres from the proximal to the distal end.
LANDMARKS = {
    'lanceiro': {
        'hips': (-.046, .002, .437), 'chest': (-.041, .004, .615),
        'neck': (-.023, .005, .750), 'head': (-.012, .005, .865),
        'armL': ((-.048, .108, .719), (-.045, .171, .622), (.003, .269, .478)),
        'armR': ((-.048, -.105, .718), (-.048, -.145, .626), (.060, -.225, .584)),
        'legL': ((-.032, .066, .442), (-.022, .097, .239), (-.055, .123, .054)),
        'legR': ((-.043, -.059, .442), (-.031, -.078, .237), (-.061, -.080, .054)),
    },
    'assassino': {
        'hips': (.017, 0, .477), 'chest': (.020, 0, .696),
        'neck': (.027, 0, .831), 'head': (.049, .002, .989),
        'armL': ((.009, .110, .786), (.017, .205, .659), (.069, .291, .501)),
        'armR': ((.009, -.109, .789), (.015, -.205, .664), (.068, -.285, .507)),
        'legL': ((.035, .064, .480), (.037, .100, .263), (.004, .115, .065)),
        'legR': ((.036, -.062, .480), (.033, -.101, .266), (.002, -.113, .065)),
    },
}
_INTO_DONOR = Quaternion((0, 0, 1), -pi / 2)


def _skeleton(class_id):
    p = LANDMARKS[class_id]
    yield 'hips', None, p['hips'], p['chest']
    yield 'chest', 'hips', p['chest'], p['neck']
    yield 'head', 'chest', p['neck'], p['head']
    for side in ('L', 'R'):
        shoulder, elbow, hand = p['arm' + side]
        hip, knee, ankle = p['leg' + side]
        yield 'arm' + side, 'chest', shoulder, elbow
        yield 'forearm' + side, 'arm' + side, elbow, hand
        yield 'leg' + side, 'hips', hip, knee
        yield 'shin' + side, 'leg' + side, knee, ankle


def _clips(donor):
    anim = donor.animation_data
    result = {}
    if anim:
        for track in anim.nla_tracks:
            if track.name in CLIPS and len(track.strips) == 1:
                strip = track.strips[0]
                action = strip.action
                bag = action_get_channelbag_for_slot(action, strip.action_slot)
                if bag:
                    result[track.name] = (strip, bag)
    missing = set(CLIPS) - result.keys()
    if missing:
        raise ValueError(f'Donor armature is missing NLA clips: {sorted(missing)}')
    return result


def _smoothstep(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def _skin(mesh, rig, layout, class_id):
    # Use capsule proximity with anatomical masks. Masks matter on the cloak,
    # in the crotch, and where the lance passes alongside the right shin.
    points = np.empty(len(mesh.data.vertices) * 3, dtype=np.float32)
    mesh.data.vertices.foreach_get('co', points)
    points = points.reshape(-1, 3)
    x, y, z = points.T
    neck_z = LANDMARKS[class_id]['neck'][2]
    hips_z = LANDMARKS[class_id]['hips'][2]
    scores = []
    for name, _, head, tail in layout:
        a, b = np.asarray(head), np.asarray(tail)
        segment = b - a
        t = np.clip(((points - a) @ segment) / (segment @ segment), 0, 1)
        delta = points - a - t[:, None] * segment
        if name == 'head':
            mask = _smoothstep(neck_z - .055, neck_z + .055, z)
        elif name.startswith(('arm', 'forearm')):
            lateral = y if name.endswith('L') else -y
            mask = _smoothstep(.065, .155, lateral) * (1 - _smoothstep(neck_z, neck_z + .06, z))
            mask *= _smoothstep(.390, .455, z)
            if class_id == 'assassino':
                # Cloak sits behind the arms and hangs to knee height.
                mask *= _smoothstep(-.093, -.044, x)
        elif name.startswith(('leg', 'shin')):
            lateral = y if name.endswith('L') else -y
            mask = _smoothstep(-.03, .035, lateral) * (1 - _smoothstep(hips_z - .03, hips_z + .10, z))
            if class_id == 'assassino':
                mask *= 1 - (1 - _smoothstep(-.080, -.035, x)) * _smoothstep(.15, .33, z)
        else:
            mask = _smoothstep(.13, .31, z) * (1 - _smoothstep(neck_z, neck_z + .10, z))
        scores.append(mask / (np.sum(delta * delta, axis=1) + .0017) ** 2.5)
    scores = np.stack(scores, axis=1)
    if class_id == 'lanceiro':
        # Baked-in shaft and spearhead follow the gripping forearm as a rigid
        # accessory. Preserve the short transition to the surrounding hand.
        shaft_x = .003 + .119 * z
        shaft_y = -.148 - .153 * z
        near_shaft = 1 - _smoothstep(.030, .050, np.hypot(x - shaft_x, y - shaft_y))
        separated = 1 - _smoothstep(-.150, -.125, y)
        grip = near_shaft * separated
        totals = scores.sum(axis=1, keepdims=True)
        np.divide(scores, totals, out=scores, where=totals > 0)
        scores *= 1 - grip[:, None]
        forearm = next(i for i, (name, *_) in enumerate(layout) if name == 'forearmR')
        scores[:, forearm] += grip
    groups = [mesh.vertex_groups.new(name=name) for name, *_ in layout]
    order = np.argsort(-scores, axis=1, kind='stable')[:, :4]
    for i, ranked in enumerate(order):
        indices = [j for j in ranked if scores[i, j] >= .015 * scores[i, ranked[0]] and scores[i, j] > 0]
        if not indices:
            raise ValueError(f'{mesh.name}: no skin influences at vertex {i}')
        total = sum(scores[i, j] for j in indices)
        for j in indices:
            groups[j].add([i], float(scores[i, j] / total), 'REPLACE')
    mod = mesh.modifiers.new('Local Skin', 'ARMATURE')
    mod.object = rig
    mod.use_deform_preserve_volume = True


def _retarget(rig, donor, clips):
    # Convert joint-local deltas through the two rest bases. This preserves
    # the donor's anatomical rotation axes without imposing its straight rest
    # limbs, or copying bone lengths, scale or lateral root translation.
    converters = {
        bone.name: (_INTO_DONOR @ bone.bone.matrix_local.to_quaternion()).inverted()
        @ donor.data.bones[bone.name].matrix_local.to_quaternion()
        for bone in rig.pose.bones
    }
    src_up = donor.data.bones['hips'].matrix_local.to_quaternion()
    dst_up = rig.data.bones['hips'].matrix_local.to_quaternion()
    hip_scale = rig.data.bones['hips'].head_local.z / donor.data.bones['hips'].head_local.z
    anim = rig.animation_data_create()
    for name in CLIPS:
        strip, bag = clips[name]
        curves = {(f.data_path, f.array_index): f for f in bag.fcurves}
        start, end = strip.action_frame_start, strip.action_frame_end
        # Sample every source frame, including a fractional final key.
        frames = [start, *range(floor(start) + 1, floor(end) + 1)]
        if frames[-1] != end:
            frames.append(end)
        action = bpy.data.actions.new(name=f'{rig.name}_{name}')
        anim.action = action
        previous = {}
        for frame in frames:
            target_frame = 1 + frame - start
            for bone in rig.pose.bones:
                path = bone.path_from_id('rotation_quaternion')
                q = Quaternion(tuple(curves[path, i].evaluate(frame) if (path, i) in curves else float(i == 0) for i in range(4))).normalized()
                basis = converters[bone.name]
                rot = basis @ q @ basis.inverted()
                if bone.name in previous and previous[bone.name].dot(rot) < 0:
                    rot.negate()
                previous[bone.name] = rot
                bone.rotation_quaternion = rot
                bone.keyframe_insert('rotation_quaternion', frame=target_frame, group=bone.name)
            hips = rig.pose.bones['hips']
            path = hips.path_from_id('location')
            source_loc = Vector([curves[path, i].evaluate(frame) if (path, i) in curves else 0 for i in range(3)])
            hips.location = dst_up.inverted() @ Vector((0, 0, (src_up @ source_loc).z * hip_scale))
            hips.keyframe_insert('location', frame=target_frame, group='hips')
        slot = anim.action_slot
        for curve in action_get_channelbag_for_slot(action, slot).fcurves:
            for key in curve.keyframe_points:
                key.interpolation = 'LINEAR'
        anim.action = None
        track = anim.nla_tracks.new(prev=anim.nla_tracks[-1] if anim.nla_tracks else None)
        track.name = name
        target = track.strips.new(name, 1, action)
        target.action_slot = slot
        target.extrapolation = 'NOTHING'
    for bone in rig.pose.bones:
        bone.matrix_basis = Matrix.Identity(4)


def attach_rig(mesh, class_id, donor_armature):
    """Bind an unskinned source mesh; return its sibling animated armature."""
    if class_id not in LANDMARKS:
        raise ValueError(f'No local rig for {class_id!r}')
    if mesh.type != 'MESH' or not mesh.data.vertices or mesh.vertex_groups:
        raise ValueError('Expected a nonempty, unskinned source mesh')
    if donor_armature.type != 'ARMATURE':
        raise ValueError('Expected the Vanguarda donor armature')
    layout = tuple(_skeleton(class_id))
    missing_bones = [name for name, *_ in layout if name not in donor_armature.data.bones]
    if missing_bones:
        raise ValueError(f'Donor armature is missing bones: {missing_bones}')
    clips = _clips(donor_armature)

    ctx = bpy.context
    if ctx.mode != 'OBJECT':
        raise RuntimeError('attach_rig requires Object Mode')
    previous_active = ctx.view_layer.objects.active
    data = bpy.data.armatures.new(f'{class_id}_rig')
    rig = bpy.data.objects.new(data.name, data)
    mesh.users_collection[0].objects.link(rig)
    rig.parent = mesh.parent
    rig.matrix_parent_inverse = mesh.matrix_parent_inverse.copy()
    rig.matrix_basis = mesh.matrix_basis.copy()
    ctx.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        for name, parent, head, tail in layout:
            bone = data.edit_bones.new(name)
            bone.head, bone.tail = head, tail
            if parent:
                bone.parent = data.edit_bones[parent]
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
        rig.select_set(False)
        ctx.view_layer.objects.active = previous_active
    _skin(mesh, rig, layout, class_id)
    _retarget(rig, donor_armature, clips)
    return rig

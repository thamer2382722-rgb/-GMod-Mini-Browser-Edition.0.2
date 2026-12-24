#!/usr/bin/env python3
"""Extract movement sequences from a Source v48 player animation model (.mdl + .ani)
into the compact shared library used by src/source-anim-retarget.js.

Usage: python3 tools/extract_source_anims.py m_anm.mdl m_anm.ani public/animations/source_male.json
"""
import base64, json, math, struct, sys
import numpy as np

# library clip -> (sequence, loop). Unarmed ("all") set; jump_slam is GMod's unarmed jump.
CLIPS = {
    'idle': ('idle_all_01', True), 'walk': ('walk_all', True), 'run': ('run_all_01', True),
    'crouchIdle': ('cidle_all', True), 'crouchWalk': ('cwalk_all', True),
    'jump': ('jump_slam', True), 'land': ('jump_land', False),
    # Two-handed set used while the gravity gun is equipped.
    'gunIdle': ('idle_physgun', True), 'gunWalk': ('walk_physgun', True), 'gunRun': ('run_physgun', True),
    'gunCrouchIdle': ('cidle_physgun', True), 'gunCrouchWalk': ('cwalk_physgun', True),
    'gunJump': ('jump_physgun', True), 'gunLand': ('jump_land', False),
}
STUDIO_DELTA, STUDIO_POST = 0x4, 0x10

mdl = open(sys.argv[1], 'rb').read()
ani = open(sys.argv[2], 'rb').read()
if mdl[:4] != b'IDST' or struct.unpack_from('<i', mdl, 4)[0] != 48 or ani[:4] != b'IDAG':
    sys.exit('Only Source v48 .mdl with its .ani file is supported.')

def u(fmt, buf, off): return struct.unpack_from('<' + fmt, buf, off)
def i(off): return u('i', mdl, off)[0]
def cstr(off): return mdl[off:mdl.index(b'\0', off)].decode('latin1')

bones = []
for k in range(i(156)):
    o = i(160) + 216 * k
    bones.append(dict(name=cstr(o + i(o)), parent=i(o + 4), pos=np.array(u('3f', mdl, o + 32)),
                      quat=np.array(u('4f', mdl, o + 44)), rot=u('3f', mdl, o + 60),
                      posscale=u('3f', mdl, o + 72), rotscale=u('3f', mdl, o + 84)))

def qmul(a, b):
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return np.array([aw*bx + ax*bw + ay*bz - az*by, aw*by - ax*bz + ay*bw + az*bx,
                     aw*bz + ax*by - ay*bx + az*bw, aw*bw - ax*bx - ay*by - az*bz])

def euler(x, y, z):  # Source RadianEuler -> quaternion
    q = lambda axis, a: np.array([*(math.sin(a / 2) * np.eye(3)[axis]), math.cos(a / 2)])
    return qmul(qmul(q(2, z), q(1, y)), q(0, x))

def quat48(o):
    x, y, z = u('3H', ani_buf, o)
    v = [(x - 32768) / 32768, (y - 32768) / 32768, ((z & 0x7fff) - 16384) / 16384]
    w = math.sqrt(max(0, 1 - sum(c * c for c in v)))
    return np.array(v + [-w if z >> 15 else w])

def quat64(o):
    n = u('Q', ani_buf, o)[0]
    v = [(((n >> s) & 0x1fffff) - 1048576) / 1048576.5 for s in (0, 21, 42)]
    w = math.sqrt(max(0, 1 - sum(c * c for c in v)))
    return np.array(v + [-w if n >> 63 else w])

def rle(o, frame):
    while True:
        valid, total = ani_buf[o], ani_buf[o + 1]
        if total == 0: return 0
        if total > frame: break
        frame -= total
        o += 2 * (valid + 1)
    return u('h', ani_buf, o + 2 * (frame + 1 if valid > frame else valid))[0]

def frame_pose(desc, frame):
    """Local (pos, quat) per bone for one frame of one animation."""
    global ani_buf
    flags, numframes = i(desc + 12), i(desc + 16)
    block, index = i(desc + 52), i(desc + 56)
    sect_off, sect_frames = i(desc + 80), i(desc + 84)
    if sect_frames:
        if numframes > sect_frames and frame == numframes - 1:
            section, local = numframes // sect_frames + 1, 0
        else:
            section, local = frame // sect_frames, frame % sect_frames
        block, index = u('2i', mdl, desc + sect_off + 8 * section)
    else:
        local = frame
    delta = bool(flags & STUDIO_DELTA)
    pose = [(np.zeros(3), np.array([0, 0, 0, 1.0])) if delta else (b['pos'], b['quat']) for b in bones]
    if block == 0:
        ani_buf, p = mdl, desc + index
    else:
        ani_buf, p = ani, u('i', mdl, i(356) + 8 * block)[0] + index
    while True:
        bone, f, nxt = u('BBh', ani_buf, p)
        if bone == 255: break
        b, d = bones[bone], p + 4
        pos, quat = pose[bone]
        if f & 0x02: quat = quat48(d); d += 6
        if f & 0x20: quat = quat64(d); d += 8
        if f & 0x01: pos = np.array(u('3e', ani_buf, d))
        def channel(ptr, scale):
            offs = u('3h', ani_buf, ptr)
            return [rle(ptr + off, local) * scale[a] if off else 0 for a, off in enumerate(offs)]
        if f & 0x08:
            a = channel(d, b['rotscale']); d += 6
            if not delta: a = [a[n] + b['rot'][n] for n in range(3)]
            quat = euler(*a)
        if f & 0x04:
            pos = np.array(channel(d, b['posscale']))
            if not delta: pos = pos + b['pos']
        pose[bone] = (pos, quat)
        if nxt == 0: break
        p += nxt
    return pose

seqs = {}
for k in range(i(188)):
    o = i(192) + 212 * k
    seqs[cstr(o + i(o + 4))] = o

def anim_desc(seq_name, cell=None):
    o = seqs[seq_name]
    gx, gy = i(o + 68), i(o + 72)
    x, y = cell or (0, 0)
    n = u('h', mdl, o + i(o + 60) + 2 * (y * gx + x))[0]
    d = i(184) + 100 * n
    return o, d, cstr(d + i(d + 4))

def pack(a): return base64.b64encode(np.asarray(a, '<f4').tobytes()).decode()

def rotate(q, v): return qmul(qmul(q, np.array([*v, 0.0])), q * [-1, -1, -1, 1])[:3]

def world_positions(frame):
    pos, quat = [], []
    for b, (p, q) in zip(bones, frame):
        k = b['parent']
        pos.append(p if k < 0 else pos[k] + rotate(quat[k], p))
        quat.append(q if k < 0 else qmul(quat[k], q))
    return pos

index = {b['name'].split('Bip01_')[-1]: n for n, b in enumerate(bones)}

def heading(frame):
    """Yaw (radians, about Source +Z) the body faces in this frame."""
    p = world_positions(frame)
    f = np.cross(p[index['L_Thigh']] - p[index['R_Thigh']], p[index['Head1']] - p[index['Pelvis']])
    return math.atan2(f[1], f[0])

# Sequences face a different way from the reference pose the models are bound in;
# turn every clip back so that both face the same direction.
rest = [(b['pos'], b['quat']) for b in bones]
base = frame_pose(anim_desc('idle_all_01')[1], 0)
turn = round((heading(base) - heading(rest)) / (math.pi / 2)) * (math.pi / 2)
unturn = np.array([0, 0, math.sin(-turn / 2), math.cos(-turn / 2)])

def align(frames):
    return [[(rotate(unturn, p), qmul(unturn, q)) if b['parent'] < 0 else (p, q)
             for b, (p, q) in zip(bones, f)] for f in frames]

def square_hips(frames):
    """The holding stance is side-on. Turn hips and legs to face forward and
    counter-turn the spine, so the arms keep aiming where they were authored to."""
    yaw = heading(frames[0]) - heading(rest)
    turn_back = np.array([0, 0, math.sin(-yaw / 2), math.cos(-yaw / 2)])
    pelvis, spine = index['Pelvis'], index['Spine']
    out = []
    for frame in frames:
        frame = list(frame)
        (pp, pq), (sp, sq) = frame[pelvis], frame[spine]
        new = qmul(turn_back, pq)
        frame[pelvis] = (pp, new)
        frame[spine] = (sp, qmul(new * [-1, -1, -1, 1], qmul(pq, sq)))
        out.append(frame)
    return out

# Cell of the 3x3 move_x (right) / move_y (forward) blend grid -> clip suffix.
DIRECTIONS = {(0, 0): '_bl', (1, 0): '_b', (2, 0): '_br', (0, 1): '_l',
              (2, 1): '_r', (0, 2): '_fl', (1, 2): '', (2, 2): '_fr'}

gun_base = frame_pose(anim_desc('idle_physgun')[1], 0)
clips = {}
def add(clip, seq_name, loop, cell=None):
    pose = gun_base if clip.startswith('gun') else base  # what an additive layer sits on
    o, d, anim_name = anim_desc(seq_name, cell)
    frames = [frame_pose(d, f) for f in range(i(d + 16))]
    if i(d + 12) & STUDIO_DELTA:  # additive layer: bake on top of the idle pose
        weights = u(f'{len(bones)}f', mdl, o + i(o + 156))
        post = i(o + 12) & STUDIO_POST
        def bake(frame):
            out = []
            for (bp, bq), (dp, dq), w in zip(pose, frame, weights):
                dq = dq * (1 if dq[3] >= 0 else -1) * w + np.array([0, 0, 0, 1 - w])
                dq /= np.linalg.norm(dq)
                out.append((bp + dp * w, qmul(bq, dq) if post else qmul(dq, bq)))
            return out
        frames = [bake(f) for f in frames]
    frames = align(frames)
    if clip in ('gunIdle', 'gunCrouchIdle', 'gunLand'):
        frames = square_hips(frames)
    if cell:
        clip += DIRECTIONS[cell]
    fps = u('f', mdl, d + 8)[0]
    clips[clip] = dict(sequence=seq_name, fps=fps, loop=loop, frames=len(frames),
                       rotations=pack([[q for _, q in f] for f in frames]),
                       pelvis=pack([f[0][0] for f in frames]))
    print(f'{clip:15s} {seq_name:12s} {anim_name:16s} frames={len(frames)}')

for clip, (seq_name, loop) in CLIPS.items():
    o = seqs[seq_name]
    if i(o + 68) == 3 and i(o + 72) == 3:  # 8-way movement blend; the centre cell is unused
        for cell in DIRECTIONS:
            add(clip, seq_name, loop, cell)
    else:
        add(clip, seq_name, loop)

library = dict(version=1, bones=[dict(name=b['name'], parent=b['parent'], pos=[round(float(v), 5) for v in b['pos']],
                                      quat=[round(float(v), 6) for v in b['quat']]) for b in bones], clips=clips)
with open(sys.argv[3], 'w') as fh:
    json.dump(library, fh, separators=(',', ':'))

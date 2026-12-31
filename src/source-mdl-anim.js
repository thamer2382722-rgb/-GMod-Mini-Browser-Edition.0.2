// Animation sequences of a Source v44-49 .mdl, including blocks kept in its .ani file.
import * as THREE from 'three';

export function parseSequences(buffer, ani = null) {
  const main = { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
  const external = ani && { view: new DataView(ani), bytes: new Uint8Array(ani) };
  // The readers below work on whichever file holds the data being decoded.
  let { view, bytes } = main;
  const i32 = (o) => view.getInt32(o, true), i16 = (o) => view.getInt16(o, true), f32 = (o) => view.getFloat32(o, true);
  const half = (o) => {
    const h = view.getUint16(o, true), e = (h >> 10) & 31, m = h & 1023, s = h >> 15 ? -1 : 1;
    return e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m * 2 ** -24;
  };
  const text = (o) => new TextDecoder('latin1').decode(bytes.subarray(o, bytes.indexOf(0, o)));
  const bones = [];
  for (let i = 0; i < i32(156); i++) {
    const o = i32(160) + 216 * i;
    const vec = (at) => [f32(o + at), f32(o + at + 4), f32(o + at + 8)];
    bones.push({ name: text(o + i32(o)).toLowerCase(), pos: vec(32), quat: [...vec(44), f32(o + 56)], rot: vec(60), posScale: vec(72), rotScale: vec(84) });
  }
  const quat48 = (o) => {
    const z = view.getUint16(o + 4, true);
    const v = [(view.getUint16(o, true) - 32768) / 32768, (view.getUint16(o + 2, true) - 32768) / 32768, ((z & 0x7fff) - 16384) / 16384];
    const w = Math.sqrt(Math.max(0, 1 - v[0] ** 2 - v[1] ** 2 - v[2] ** 2));
    return [...v, z >> 15 ? -w : w];
  };
  const quat64 = (o) => {
    const n = view.getBigUint64(o, true);
    const v = [0n, 21n, 42n].map((s) => (Number((n >> s) & 0x1fffffn) - 1048576) / 1048576.5);
    const w = Math.sqrt(Math.max(0, 1 - v[0] ** 2 - v[1] ** 2 - v[2] ** 2));
    return [...v, n >> 63n ? -w : w];
  };
  const runLength = (o, frame) => {
    for (;;) {
      const valid = bytes[o], total = bytes[o + 1];
      if (!total) return 0;
      if (total > frame) return i16(o + 2 * (valid > frame ? frame + 1 : valid));
      frame -= total;
      o += 2 * (valid + 1);
    }
  };
  const euler = ([x, y, z]) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZYX')).toArray();

  function framePose(desc, frame) {
    const delta = Boolean(i32(desc + 12) & 4), frames = i32(desc + 16);
    let block = i32(desc + 52), index = i32(desc + 56), local = frame;
    const sectionOffset = i32(desc + 80), sectionFrames = i32(desc + 84);
    if (sectionFrames) {
      const last = frames > sectionFrames && frame === frames - 1;
      const section = last ? Math.floor(frames / sectionFrames) + 1 : Math.floor(frame / sectionFrames);
      local = last ? 0 : frame % sectionFrames;
      block = i32(desc + sectionOffset + 8 * section);
      index = i32(desc + sectionOffset + 8 * section + 4);
    }
    const pose = bones.map((b) => delta ? { pos: [0, 0, 0], quat: [0, 0, 0, 1] } : { pos: b.pos, quat: b.quat });
    let start = desc + index;
    if (block) {
      // studiohdr: numanimblocks 352, animblockindex 356; each block is {datastart, dataend}.
      if (!external || block < 0 || block >= i32(352)) return pose;
      start = i32(i32(356) + 8 * block) + index;
      ({ view, bytes } = external);
    }
    for (let p = start; p >= 0 && p + 4 <= bytes.length;) {
      const bone = bytes[p], flags = bytes[p + 1], next = i16(p + 2);
      if (bone === 255 || !bones[bone]) break;
      const b = bones[bone];
      let d = p + 4, { pos, quat } = pose[bone];
      if (flags & 0x02) { quat = quat48(d); d += 6; }
      if (flags & 0x20) { quat = quat64(d); d += 8; }
      if (flags & 0x01) pos = [half(d), half(d + 2), half(d + 4)];
      const channels = (at, scale) => [0, 1, 2].map((a) => {
        const offset = i16(at + a * 2);
        return offset ? runLength(at + offset, local) * scale[a] : 0;
      });
      if (flags & 0x08) {
        const a = channels(d, b.rotScale); d += 6;
        quat = euler(delta ? a : a.map((v, n) => v + b.rot[n]));
      }
      if (flags & 0x04) {
        const a = channels(d, b.posScale);
        pos = delta ? a : a.map((v, n) => v + b.pos[n]);
      }
      pose[bone] = { pos, quat };
      if (!next) break;
      p += next;
    }
    ({ view, bytes } = main);
    return pose;
  }

  const sequences = [];
  for (let s = 0; s < i32(188); s++) {
    const o = i32(192) + 212 * s;
    const animation = i16(o + i32(o + 60));
    const desc = i32(184) + 100 * animation;
    const frames = i32(desc + 16), fps = f32(desc + 8) || 30;
    sequences.push({
      name: text(o + i32(o + 4)), activity: i32(o + 8) ? text(o + i32(o + 8)).toUpperCase() : '', bones, loop: Boolean(i32(o + 12) & 1), frames, fps,
      duration: Math.max(frames - 1, 1) / fps,
      pose: (frame) => framePose(desc, frame)
    });
  }
  return sequences;
}

/**
 * AnimationClips for a skeleton in the model's bone order. A shared animation model
 * ($includemodel) has its own bone order, so pass match to map its bones by name.
 */
export function buildClips(buffer, bones, { ani = null, match = false } = {}) {
  const clips = new Map();
  const byName = match && new Map(bones.map((bone) => [bone.name.toLowerCase(), bone]));
  for (const sequence of parseSequences(buffer, ani)) {
    const targets = match ? sequence.bones.map((bone) => byName.get(bone.name)) : bones;
    const count = Math.max(sequence.frames, 2);
    const times = new Float32Array(count);
    const positions = targets.map(() => new Float32Array(count * 3));
    const rotations = targets.map(() => new Float32Array(count * 4));
    for (let f = 0; f < count; f++) {
      times[f] = f / sequence.fps;
      sequence.pose(Math.min(f, sequence.frames - 1)).forEach((bone, i) => {
        if (!targets[i]) return;
        positions[i].set(bone.pos, f * 3);
        rotations[i].set(bone.quat, f * 4);
      });
    }
    const tracks = targets.flatMap((bone, i) => !bone ? [] : [
      new THREE.VectorKeyframeTrack(bone.uuid + '.position', times, positions[i]),
      new THREE.QuaternionKeyframeTrack(bone.uuid + '.quaternion', times, rotations[i])
    ]);
    const clip = new THREE.AnimationClip(sequence.name, -1, tracks);
    clip.userData = { activity: sequence.activity };
    clips.set(sequence.name.toLowerCase(), { clip, loop: sequence.loop, duration: sequence.duration, activity: sequence.activity });
  }
  return clips;
}

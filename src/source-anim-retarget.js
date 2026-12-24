// Shared Source movement animations, retargeted at load time to any compatible
// humanoid skeleton. The library (public/animations/source_male.json) is built by
// tools/extract_source_anims.py from a Source player animation .mdl/.ani pair.
import * as THREE from 'three';

const LIBRARY_URL = './public/animations/source_male.json?v=3';

// ---------------------------------------------------------------- bone naming

/** Maps a bone name from ValveBiped, Bip01, Mixamo or generic rigs to a slot. */
export function canonicalBoneName(rawName) {
  let n = String(rawName || '').toLowerCase()
    .replace(/^.*[:|]/, '')
    .replace(/valvebiped|mixamorig\d*|bip0*\d+|^bip(?=[^a-z])/g, '')
    .replace(/[^a-z0-9]/g, '');

  let side = '';
  const take = (pattern, value) => {
    if (side || !pattern.test(n)) return;
    side = value;
    n = n.replace(pattern, '');
  };
  take(/^left/, 'L'); take(/^right/, 'R');
  take(/left$/, 'L'); take(/right$/, 'R');
  take(/^l(?=(clav|shoulder|upper|fore|lower|arm|hand|thigh|calf|shin|leg|upleg|foot|toe|finger|thumb|index|middle|ring|pinky))/, 'L');
  take(/^r(?=(clav|shoulder|upper|fore|lower|arm|hand|thigh|calf|shin|leg|upleg|foot|toe|finger|thumb|index|middle|ring|pinky))/, 'R');
  take(/l$(?<!tail)/, 'L'); take(/r$(?<!finger)/, 'R');

  if (!side) {
    if (/^(pelvis|hips?)$/.test(n)) return 'pelvis';
    const spine = n.match(/^spine0*(\d*)$/);
    if (spine) return 'spine' + (spine[1] || '0');
    if (/^neck\d?$/.test(n)) return 'neck';
    if (/^head\d?$/.test(n)) return 'head';
    if (n === 'chest') return 'spine1';
    if (n === 'upperchest') return 'spine2';
    return null;
  }

  const limbs = [
    [/^(clavicle|shoulder|collar)$/, 'clavicle'],
    [/^(upperarm|uparm|arm)$/, 'upperarm'],
    [/^(forearm|lowerarm)$/, 'forearm'],
    [/^hand$/, 'hand'],
    [/^(thigh|upleg|upperleg)$/, 'thigh'],
    [/^(calf|shin|leg|lowerleg)$/, 'calf'],
    [/^foot$/, 'foot'],
    [/^(toe0?|toebase)$/, 'toe']
  ];
  for (const [pattern, slot] of limbs) if (pattern.test(n)) return side + '_' + slot;

  // Valve: Finger0, Finger01, Finger02 … Finger42. Mixamo: HandThumb1 … HandPinky3.
  const valve = n.match(/^finger([0-4])([12]?)$/);
  if (valve) return `${side}_finger${valve[1]}_${valve[2] || '0'}`;
  const named = n.match(/^(?:hand)?(thumb|index|middle|ring|pinky)0?([1-3])$/);
  if (named) {
    const finger = ['thumb', 'index', 'middle', 'ring', 'pinky'].indexOf(named[1]);
    return `${side}_finger${finger}_${named[2] - 1}`;
  }
  return null;
}

// Numbered spine bones differ between rigs (Spine/1/2/4 vs Spine/1/2), so they
// are ordered by number and matched from the pelvis upwards.
function nameSpine(slots) {
  const spine = [...slots.keys()].filter((key) => /^spine\d+$/.test(key))
    .sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
  const renamed = spine.map((key) => slots.get(key));
  spine.forEach((key) => slots.delete(key));
  renamed.forEach((bone, index) => slots.set('spine' + index, bone));
  return slots;
}

const REQUIRED = ['pelvis', 'spine0', 'head',
  ...['L', 'R'].flatMap((s) => ['upperarm', 'forearm', 'hand', 'thigh', 'calf', 'foot'].map((p) => s + '_' + p))];

// [ancestor, descendant] pairs that a genuine humanoid hierarchy must satisfy.
const HIERARCHY = [['pelvis', 'spine0'], ['spine0', 'head'],
  ...['L', 'R'].flatMap((s) => [
    ['pelvis', s + '_thigh'], [s + '_thigh', s + '_calf'], [s + '_calf', s + '_foot'],
    ['spine0', s + '_upperarm'], [s + '_upperarm', s + '_forearm'], [s + '_forearm', s + '_hand']
  ])];

/** Returns { slots } for a compatible skeleton, or { reason } when incompatible. */
export function analyzeSkeleton(root) {
  const skinned = new Set();
  root.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.bones.forEach((b) => skinned.add(b)); });
  if (!skinned.size) return { reason: 'no skinned skeleton' };

  const slots = new Map();
  root.traverse((o) => {
    if (!skinned.has(o)) return;
    const slot = canonicalBoneName(o.userData?.name || o.name);
    if (slot && !slots.has(slot)) slots.set(slot, o);
  });
  nameSpine(slots);

  const missing = REQUIRED.filter((slot) => !slots.has(slot));
  if (missing.length) return { reason: 'missing bones: ' + missing.join(', ') };

  for (const [ancestor, descendant] of HIERARCHY) {
    let node = slots.get(descendant).parent;
    while (node && node !== slots.get(ancestor)) node = node.parent;
    if (!node) return { reason: `unexpected hierarchy: ${descendant} is not under ${ancestor}` };
  }
  return { slots };
}

// ---------------------------------------------------------------- library

let libraryPromise = null;

function decodeFloats(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

function prepareLibrary(data) {
  const bones = data.bones.map((b) => ({
    parent: b.parent,
    slot: canonicalBoneName(b.name),
    pos: new THREE.Vector3().fromArray(b.pos),
    quat: new THREE.Quaternion().fromArray(b.quat)
  }));
  const slots = new Map();
  bones.forEach((b, i) => { if (b.slot && !slots.has(b.slot)) slots.set(b.slot, i); });
  nameSpine(slots);
  bones.forEach((b) => { b.slot = null; });
  slots.forEach((index, slot) => { bones[index].slot = slot; });

  const restPos = [], restQuat = [];
  bones.forEach((b, i) => {
    const p = b.parent;
    restQuat[i] = p < 0 ? b.quat.clone() : restQuat[p].clone().multiply(b.quat);
    restPos[i] = p < 0 ? b.pos.clone() : b.pos.clone().applyQuaternion(restQuat[p]).add(restPos[p]);
  });

  const clips = {};
  for (const [name, c] of Object.entries(data.clips)) {
    clips[name] = { ...c, rotations: decodeFloats(c.rotations), pelvis: decodeFloats(c.pelvis) };
  }
  return { bones, slots, restPos, restQuat, clips };
}

function loadLibrary() {
  if (!libraryPromise) {
    libraryPromise = fetch(LIBRARY_URL)
      .then((response) => {
        if (!response.ok) throw new Error('Animation library HTTP ' + response.status);
        return response.json();
      })
      .then(prepareLibrary)
      .catch((error) => { libraryPromise = null; throw error; });
  }
  return libraryPromise;
}

// ---------------------------------------------------------------- retargeting

/** Orientation of a skeleton from its anatomy, independent of file axis conventions. */
function anatomyBasis(position) {
  const up = position('head').clone().sub(position('pelvis')).normalize();
  const left = position('L_thigh').clone().sub(position('R_thigh'));
  left.addScaledVector(up, -left.dot(up)).normalize();
  const forward = new THREE.Vector3().crossVectors(left, up);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(left, up, forward));
}

// The bone whose direction defines how each limb segment points.
const AIM = {};
for (const s of ['L', 'R']) {
  AIM[s + '_clavicle'] = s + '_upperarm';
  AIM[s + '_upperarm'] = s + '_forearm';
  AIM[s + '_forearm'] = s + '_hand';
  AIM[s + '_thigh'] = s + '_calf';
  AIM[s + '_calf'] = s + '_foot';
  AIM[s + '_foot'] = s + '_toe';
  for (let f = 0; f < 5; f++) {
    AIM[`${s}_finger${f}_0`] = `${s}_finger${f}_1`;
    AIM[`${s}_finger${f}_1`] = `${s}_finger${f}_2`;
  }
}

/** Snapshot of the bind pose. Must be taken before any mixer moves the bones. */
function captureRig(root, slots) {
  root.updateMatrixWorld(true);
  const bones = [];
  root.traverse((o) => { if (o.isBone) bones.push(o); });
  const rest = new Map(bones.map((bone) => [bone, {
    position: bone.getWorldPosition(new THREE.Vector3()),
    quaternion: bone.getWorldQuaternion(new THREE.Quaternion()),
    local: bone.quaternion.clone()
  }]));
  const pelvis = slots.get('pelvis');
  const pelvisParent = pelvis.parent.matrixWorld.clone();
  const pelvisParentQuat = pelvis.parent.getWorldQuaternion(new THREE.Quaternion());
  const signature = bones.map((b) => {
    const r = rest.get(b);
    return [b.name, ...r.position.toArray(), ...r.quaternion.toArray()]
      .map((v) => typeof v === 'number' ? v.toFixed(3) : v).join(',');
  }).join(';') + '|' + pelvisParent.elements.map((v) => v.toFixed(4)).join(',');
  return { bones, rest, pelvisParent, pelvisParentQuat, signature };
}

function buildClips(library, rig, slots) {
  const source = (slot) => library.restPos[library.slots.get(slot)];
  const target = (slot) => rig.rest.get(slots.get(slot)).position;
  // Rotation taking source-file space into this model's space.
  const basis = anatomyBasis(target).multiply(anatomyBasis(source).invert());
  const basisInverse = basis.clone().invert();

  const height = (position) => position('pelvis').distanceTo(position('L_thigh'))
    + position('L_thigh').distanceTo(position('L_calf'))
    + position('L_calf').distanceTo(position('L_foot'));
  const ratio = height(target) / height(source);

  // Per mapped bone: the target pose that matches the source rest pose.
  const mapped = new Map();
  for (const [slot, bone] of slots) {
    const index = library.slots.get(slot);
    if (index === undefined) continue;
    const align = new THREE.Quaternion();
    const child = AIM[slot];
    if (child && slots.has(child) && library.slots.has(child)) {
      const have = target(child).clone().sub(target(slot)).normalize();
      const want = source(child).clone().sub(source(slot)).applyQuaternion(basis).normalize();
      if (have.lengthSq() && want.lengthSq()) align.setFromUnitVectors(have, want);
    } else if (/_(hand|toe|finger\d_2)$/.test(slot)) {
      // End bones follow their parent's alignment.
      const parent = mapped.get(bone.parent);
      if (parent) align.copy(parent.align);
    }
    const aligned = align.clone().multiply(rig.rest.get(bone).quaternion);
    mapped.set(bone, { index, align, aligned, restInverse: library.restQuat[index].clone().invert(), values: [] });
  }

  const pelvis = slots.get('pelvis');
  const pelvisRest = target('pelvis');
  const sourcePelvisRest = source('pelvis');
  const toPelvisLocal = rig.pelvisParent.clone().invert();
  const count = library.bones.length;
  const clips = {};

  const sourceWorld = library.bones.map(() => new THREE.Quaternion());
  const targetWorld = new Map(rig.bones.map((b) => [b, new THREE.Quaternion()]));
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const parentWorld = new THREE.Quaternion();

  for (const [name, clip] of Object.entries(library.clips)) {
    const times = new Float32Array(clip.frames);
    const pelvisValues = new Float32Array(clip.frames * 3);
    mapped.forEach((m) => { m.values = new Float32Array(clip.frames * 4); });

    for (let f = 0; f < clip.frames; f++) {
      times[f] = f / clip.fps;
      for (let i = 0; i < count; i++) {
        const local = q.fromArray(clip.rotations, (f * count + i) * 4);
        const p = library.bones[i].parent;
        if (p < 0) sourceWorld[i].copy(local);
        else sourceWorld[i].multiplyQuaternions(sourceWorld[p], local);
      }
      // rig.bones is in traversal order, so parents are solved before children.
      for (const bone of rig.bones) {
        const world = targetWorld.get(bone);
        const solvedParent = targetWorld.get(bone.parent);
        if (solvedParent) parentWorld.copy(solvedParent);
        else bone.parent.getWorldQuaternion(parentWorld);
        const m = mapped.get(bone);
        if (!m) { world.multiplyQuaternions(parentWorld, rig.rest.get(bone).local); continue; }
        // world = basis * (sourceAnim * sourceRest^-1) * basis^-1 * alignedTargetRest
        world.multiplyQuaternions(basis, sourceWorld[m.index])
          .multiply(m.restInverse).multiply(basisInverse).multiply(m.aligned);
        q.copy(parentWorld).invert().multiply(world).normalize();
        if (f && q.x * m.values[f * 4 - 4] + q.y * m.values[f * 4 - 3]
          + q.z * m.values[f * 4 - 2] + q.w * m.values[f * 4 - 1] < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        q.toArray(m.values, f * 4);
      }
      v.fromArray(clip.pelvis, f * 3).sub(sourcePelvisRest).applyQuaternion(basis)
        .multiplyScalar(ratio).add(pelvisRest).applyMatrix4(toPelvisLocal);
      v.toArray(pelvisValues, f * 3);
    }

    const tracks = [new THREE.VectorKeyframeTrack(pelvis.name + '.position', times, pelvisValues)];
    mapped.forEach((m, bone) => {
      tracks.push(new THREE.QuaternionKeyframeTrack(bone.name + '.quaternion', times, m.values));
    });
    clips[name] = new THREE.AnimationClip(name, -1, tracks);
  }
  return clips;
}

const clipCache = new Map(); // skeleton signature -> clips

/**
 * Retargets the shared library onto a freshly loaded model.
 * Call synchronously after loading (the bind pose is read before any await).
 * Resolves to null for incompatible skeletons, leaving the model untouched.
 */
export function retargetSharedAnimations(root) {
  const { slots, reason } = analyzeSkeleton(root);
  if (!slots) {
    console.info('Shared Source animations not applied: ' + reason);
    return Promise.resolve(null);
  }
  const rig = captureRig(root, slots);
  return loadLibrary().then((library) => {
    if (!clipCache.has(rig.signature)) {
      if (clipCache.size >= 4) clipCache.delete(clipCache.keys().next().value);
      clipCache.set(rig.signature, buildClips(library, rig, slots));
    }
    return clipCache.get(rig.signature);
  });
}

/** True when a GLB ships its own locomotion clips; those are always preferred. */
export function hasEmbeddedLocomotion(clips = []) {
  return clips.some((clip) => /walk|run/i.test(clip.name));
}

import * as THREE from 'three';

const UPPER_BODY_BONE = /(clavicle|upperarm|forearm|hand|finger)/i;

// Source SMD axes (X forward, Y left, Z up) -> glTF/Three.js axes
// (X right, Y up, Z forward). Convert rotations by changing basis rather
// than assigning Source Euler angles directly to the GLB skeleton.
const SOURCE_TO_GLTF = new THREE.Matrix4().set(
  0, -1, 0, 0,
  0, 0, 1, 0,
  -1, 0, 0, 0,
  0, 0, 0, 1
);
const GLTF_TO_SOURCE = SOURCE_TO_GLTF.clone().transpose();
const sourceBasis = new THREE.Quaternion().setFromRotationMatrix(SOURCE_TO_GLTF);
const inverseSourceBasis = new THREE.Quaternion().setFromRotationMatrix(GLTF_TO_SOURCE);

/**
 * Convert the Source Engine SMD idle animation into Three.js tracks for the
 * character's own skeleton. The first SMD frame contains the actual
 * two-handed Gravity Gun pose; it must be applied as the base pose rather
 * than subtracted away as if it were a neutral reference frame.
 */
export async function loadGravgunIdleAnimation(characterRoot, options = {}) {
  const url = options.url || './public/animations/HL2DM_Idle_Gravgun.smd';

  // Snapshot the GLB bind pose synchronously, before the animation mixer can
  // move any bones while the SMD file is being fetched.
  const bindPose = new Map();
  characterRoot.traverse((object) => {
    if (!object.isBone) return;
    bindPose.set(object.uuid, {
      position: object.position.clone(),
      quaternion: object.quaternion.clone()
    });
  });

  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error('HTTP ' + response.status);

    const source = await response.text();
    const lines = source.split(/\r?\n/);
    const nodes = new Map();
    const frames = [];
    let section = '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line === 'nodes' || line === 'skeleton') {
        section = line;
        continue;
      }
      if (line === 'end') {
        section = '';
        continue;
      }

      if (section === 'nodes') {
        const match = line.match(/^(\d+)\s+"([^"]+)"\s+(-?\d+)$/);
        if (match) nodes.set(Number(match[1]), match[2]);
        continue;
      }

      if (section === 'skeleton') {
        const timeMatch = line.match(/^time\s+(\d+)$/);
        if (timeMatch) {
          frames.push({ time: Number(timeMatch[1]), bones: new Map() });
          continue;
        }

        const values = line.split(/\s+/).map(Number);
        if (values.length === 7 && values.every(Number.isFinite) && frames.length) {
          frames[frames.length - 1].bones.set(values[0], values.slice(1));
        }
      }
    }

    if (frames.length < 2 || !nodes.size) {
      throw new Error('SMD has no usable animation frames.');
    }

    const canonicalBoneName = (name) => {
      let value = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      value = value.replace(/^mixamorig/, '').replace(/^armature/, '');
      value = value.replace(/^valvebiped/, '').replace(/^bip01/, '');

      const aliases = {
        rhand: 'righthand',
        lhand: 'lefthand',
        rforearm: 'rightforearm',
        lforearm: 'leftforearm',
        rupperarm: 'rightarm',
        lupperarm: 'leftarm',
        rightupperarm: 'rightarm',
        leftupperarm: 'leftarm',
        rclavicle: 'rightshoulder',
        lclavicle: 'leftshoulder',
        rightclavicle: 'rightshoulder',
        leftclavicle: 'leftshoulder',
        rshoulder: 'rightshoulder',
        lshoulder: 'leftshoulder',
        shoulderl: 'leftshoulder',
        shoulderr: 'rightshoulder',
        upperarml: 'leftarm',
        upperarmr: 'rightarm',
        lowerarml: 'leftforearm',
        lowerarmr: 'rightforearm',
        handl: 'lefthand',
        handr: 'righthand',
        rthigh: 'rightupleg',
        lthigh: 'leftupleg',
        rcalf: 'rightleg',
        lcalf: 'leftleg',
        rfoot: 'rightfoot',
        lfoot: 'leftfoot',
        pelvis: 'hips',
        spine1: 'spine',
        spine2: 'spine1',
        spine4: 'chest',
        neck1: 'neck',
        head1: 'head'
      };
      return aliases[value] || value;
    };

    const boneByName = new Map();
    const boneByCanonicalName = new Map();
    const targetBoneNames = [];
    characterRoot.traverse((object) => {
      if (!object.isBone) return;
      targetBoneNames.push(object.name);
      boneByName.set(object.name, object);
      const key = canonicalBoneName(object.name);
      if (!boneByCanonicalName.has(key)) boneByCanonicalName.set(key, object);
    });

    const resolved = [];
    for (const [boneId, sourceName] of nodes) {
      // Keep the GLB torso, head, and legs untouched. This pass animates
      // only the weapon-holding arms and fingers.
      if (!UPPER_BODY_BONE.test(sourceName)) continue;

      let targetBone = boneByName.get(sourceName);
      if (!targetBone) {
        targetBone = boneByCanonicalName.get(canonicalBoneName(sourceName));
      }
      if (targetBone && !resolved.some((entry) => entry.bone === targetBone)) {
        resolved.push({ boneId, sourceName, bone: targetBone });
      }
    }

    const armMatches = resolved.filter((entry) =>
      /(clavicle|upperarm|forearm|hand|shoulder|elbow|wrist)/i.test(entry.sourceName)
    );
    if (armMatches.length < 4) {
      throw new Error(
        'Only ' + armMatches.length +
        ' GravGun arm bones matched the character rig; expected at least 4. Target GLB bones: ' +
        (targetBoneNames.join(', ') || 'NO THREE.JS BONE OBJECTS FOUND')
      );
    }

    const tracks = [];
    const frameRate = 30;
    const sourceUnitScale = 0.01;

    for (const entry of resolved) {
      const { boneId, bone } = entry;
      const rest = bindPose.get(bone.uuid);
      if (!rest) continue;

      const validFrames = frames.filter((frame) => frame.bones.has(boneId));
      if (validFrames.length < 2) continue;

      const firstPose = validFrames[0].bones.get(boneId);
      const times = [];
      const positions = [];
      const rotations = [];

      for (const frame of validFrames) {
        const pose = frame.bones.get(boneId);
        times.push((frame.time - validFrames[0].time) / frameRate);

        // SMD's first frame is already the Gravity Gun holding pose.
        // Apply its local rotation on top of the GLB bind pose, then retain
        // the small frame-to-frame motion as the idle loop plays.
        const sourceEuler = new THREE.Euler(pose[3], pose[4], pose[5], 'XYZ');
        const sourceQuaternion = new THREE.Quaternion().setFromEuler(sourceEuler);
        // Re-express the Source Engine local rotation in the glTF coordinate
        // basis. Directly copying this quaternion is incorrect because Source
        // uses Z-up while this character is Y-up.
        const sourceInTargetBasis = sourceBasis.clone()
          .multiply(sourceQuaternion)
          .multiply(inverseSourceBasis)
          .normalize();

        // SMD rotations are pose rotations, while the target GLB bones have
        // their own bind-pose orientation. Compose the converted SMD pose
        // with that bind orientation instead of overwriting it. Replacing the
        // bind quaternion was the reason the retargeted arms stayed distorted.
        const targetQuaternion = sourceInTargetBasis.clone()
          .multiply(rest.quaternion)
          .normalize();

        rotations.push(
          targetQuaternion.x,
          targetQuaternion.y,
          targetQuaternion.z,
          targetQuaternion.w
        );

        // Keep only SMD translation changes; never replace the GLB's bone
        // offsets with Source Engine model-space units.
        const sourceDelta = new THREE.Vector3(
          pose[0] - firstPose[0],
          pose[1] - firstPose[1],
          pose[2] - firstPose[2]
        ).applyMatrix4(SOURCE_TO_GLTF).multiplyScalar(sourceUnitScale);
        positions.push(
          rest.position.x + sourceDelta.x,
          rest.position.y + sourceDelta.y,
          rest.position.z + sourceDelta.z
        );
      }

      tracks.push(new THREE.VectorKeyframeTrack(
        bone.name + '.position', times, positions
      ));
      tracks.push(new THREE.QuaternionKeyframeTrack(
        bone.name + '.quaternion', times, rotations
      ));
    }

    if (tracks.length < 8) {
      throw new Error('Matched SMD bones did not produce enough upper-body animation tracks.');
    }

    const duration = Math.max(...tracks[0].times);
    const clip = new THREE.AnimationClip('gravgun_idle', duration, tracks);

    console.info(
      'Gravity Gun idle loaded:',
      resolved.length,
      'upper-body bones;',
      armMatches.length,
      'arm bones;',
      tracks.length,
      'tracks; duration:',
      duration
    );
    return clip;
  } catch (error) {
    console.warn('Gravity Gun idle animation could not be loaded; using the built-in idle.', error);
    throw error;
  }
}

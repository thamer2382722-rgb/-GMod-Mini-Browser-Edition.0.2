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
        if (match) nodes.set(Number(match[1]), { name: match[2], parent: Number(match[3]) });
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
    for (const [boneId, sourceNode] of nodes) {
      const sourceName = sourceNode.name;
      // Keep the GLB torso, head, and legs untouched. This pass animates
      // only the weapon-holding arms and fingers.
      if (!UPPER_BODY_BONE.test(sourceName)) continue;

      let targetBone = boneByName.get(sourceName);
      if (!targetBone) {
        targetBone = boneByCanonicalName.get(canonicalBoneName(sourceName));
      }
      if (targetBone && !resolved.some((entry) => entry.bone === targetBone)) {
        resolved.push({ boneId, sourceName, sourceParentId: sourceNode.parent, bone: targetBone });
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

    // Build a two-handed hold pose with two-bone IK on the actual GLB rig.
    // The SMD provides the idle loop timing, but its local joint axes are not
    // identical to this custom character's axes. Copying those rotations
    // directly causes the arms to point upward or twist.
    characterRoot.updateMatrixWorld(true);

    const chest = boneByCanonicalName.get('chest');
    const getBone = (key) => boneByCanonicalName.get(key);
    const leftUpper = getBone('leftarm');
    const leftLower = getBone('leftforearm');
    const leftHand = getBone('lefthand');
    const rightUpper = getBone('rightarm');
    const rightLower = getBone('rightforearm');
    const rightHand = getBone('righthand');

    if (!chest || !leftUpper || !leftLower || !leftHand ||
        !rightUpper || !rightLower || !rightHand) {
      throw new Error('The character rig is missing a shoulder, elbow, or hand bone required for the GravGun hold.');
    }

    const restOf = (bone) => ({
      position: bone.getWorldPosition(new THREE.Vector3()),
      quaternion: bone.getWorldQuaternion(new THREE.Quaternion())
    });
    const chestRest = restOf(chest);
    const chestForward = new THREE.Vector3(0, 0, 1)
      .applyQuaternion(chestRest.quaternion).normalize();
    const chestRight = new THREE.Vector3(1, 0, 0)
      .applyQuaternion(chestRest.quaternion).normalize();
    const chestUp = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(chestRest.quaternion).normalize();

    const makeArmTracks = (sideName, upper, lower, hand, sideSign) => {
      const upperRest = restOf(upper);
      const lowerRest = restOf(lower);
      const handRest = restOf(hand);
      const parentRestQuaternion = upper.parent
        ? upper.parent.getWorldQuaternion(new THREE.Quaternion())
        : new THREE.Quaternion();
      const upperLength = upperRest.position.distanceTo(lowerRest.position);
      const lowerLength = lowerRest.position.distanceTo(handRest.position);
      if (upperLength < 0.05 || lowerLength < 0.05) {
        throw new Error('The ' + sideName + ' arm has invalid joint lengths.');
      }

      const times = [];
      const upperRotations = [];
      const lowerRotations = [];
      const diagnostics = [];

      for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
        const frame = frames[frameIndex];
        const phase = frames.length > 1
          ? (frame.time - frames[0].time) / (frames[frames.length - 1].time - frames[0].time)
          : 0;
        const sway = Math.sin(phase * Math.PI * 2) * 0.006;
        const lift = Math.cos(phase * Math.PI * 2) * 0.003;

        // Both hands meet in front of the chest around the Gravity Gun grip.
        const wristGoal = chestRest.position.clone()
          .addScaledVector(chestForward, 0.36 + sway)
          .addScaledVector(chestRight, sideSign * (0.105 + sway * 0.25))
          .addScaledVector(chestUp, -0.025 + lift);

        const shoulder = upperRest.position;
        const toWrist = wristGoal.clone().sub(shoulder);
        const distance = THREE.MathUtils.clamp(
          toWrist.length(),
          Math.abs(upperLength - lowerLength) + 0.001,
          upperLength + lowerLength - 0.001
        );
        const direction = toWrist.normalize();
        const along = (upperLength * upperLength - lowerLength * lowerLength + distance * distance) /
          (2 * distance);
        const bendHeight = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));

        // Bend elbows outward, away from the torso, while the wrists stay
        // close together in front of the chest.
        const bendDirection = chestRight.clone()
          .multiplyScalar(sideSign)
          .addScaledVector(direction, -chestRight.clone().multiplyScalar(sideSign).dot(direction))
          .normalize();
        if (bendDirection.lengthSq() < 0.5) {
          bendDirection.copy(chestUp).cross(direction).normalize();
        }
        const elbowGoal = shoulder.clone()
          .addScaledVector(direction, along)
          .addScaledVector(bendDirection, bendHeight);

        const upperRestDirection = lowerRest.position.clone()
          .sub(upperRest.position).normalize();
        const upperGoalDirection = elbowGoal.clone()
          .sub(shoulder).normalize();
        const upperAlign = new THREE.Quaternion().setFromUnitVectors(
          upperRestDirection, upperGoalDirection
        );
        const upperWorldQuaternion = upperAlign
          .multiply(upperRest.quaternion.clone()).normalize();

        const lowerRestDirection = handRest.position.clone()
          .sub(lowerRest.position).normalize();
        const lowerGoalDirection = wristGoal.clone()
          .sub(elbowGoal).normalize();
        const lowerAlign = new THREE.Quaternion().setFromUnitVectors(
          lowerRestDirection, lowerGoalDirection
        );
        const lowerWorldQuaternion = lowerAlign
          .multiply(lowerRest.quaternion.clone()).normalize();

        const upperLocalQuaternion = parentRestQuaternion.clone().invert()
          .multiply(upperWorldQuaternion).normalize();
        const lowerLocalQuaternion = upperWorldQuaternion.clone().invert()
          .multiply(lowerWorldQuaternion).normalize();

        times.push((frame.time - frames[0].time) / 30);
        upperRotations.push(
          upperLocalQuaternion.x, upperLocalQuaternion.y,
          upperLocalQuaternion.z, upperLocalQuaternion.w
        );
        lowerRotations.push(
          lowerLocalQuaternion.x, lowerLocalQuaternion.y,
          lowerLocalQuaternion.z, lowerLocalQuaternion.w
        );

        if (frameIndex === 0) {
          diagnostics.push({
            side: sideName,
            upperBone: upper.name,
            lowerBone: lower.name,
            handBone: hand.name,
            upperLength,
            lowerLength,
            shoulder: shoulder.toArray(),
            elbowGoal: elbowGoal.toArray(),
            wristGoal: wristGoal.toArray()
          });
        }
      }

      return {
        diagnostics,
        tracks: [
          new THREE.QuaternionKeyframeTrack(upper.name + '.quaternion', times, upperRotations),
          new THREE.QuaternionKeyframeTrack(lower.name + '.quaternion', times, lowerRotations)
        ]
      };
    };

    const leftArm = makeArmTracks('left', leftUpper, leftLower, leftHand, 1);
    const rightArm = makeArmTracks('right', rightUpper, rightLower, rightHand, -1);
    const tracks = [...leftArm.tracks, ...rightArm.tracks];

    if (tracks.length < 4) {
      throw new Error('The character rig did not produce both GravGun arm tracks.');
    }

    const duration = Math.max(...tracks[0].times);
    const clip = new THREE.AnimationClip('gravgun_idle', duration, tracks);
    clip.userData = clip.userData || {};
    clip.userData.retargetDebug = [...leftArm.diagnostics, ...rightArm.diagnostics];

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

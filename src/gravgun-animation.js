import * as THREE from 'three';

const UPPER_BODY_BONE = /(clavicle|upperarm|forearm|hand|finger)/i;

/**
 * Build a Gravity Gun idle clip for the custom GLB skeleton.
 * The Source SMD supplies the animation's loop timing and arm-bone identity;
 * a rig-aware two-bone IK solver creates the actual weapon-holding pose.
 * This avoids copying incompatible Source local rotations onto the GLB rig.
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

    // Add a restrained full-body idle while keeping the Gravity Gun grip stable.
    // All rotations are offsets from the captured GLB bind pose, not Source
    // local rotations, because the two skeletons use different joint axes.
    const makeBodyRotationTrack = (bone, axis, amplitude, phaseOffset = 0) => {
      if (!bone) return null;
      const rest = bindPose.get(bone.uuid);
      if (!rest) return null;

      const localAxis = new THREE.Vector3(axis[0], axis[1], axis[2]).normalize();
      const times = [];
      const values = [];

      for (const frame of frames) {
        const phase = ((frame.time - frames[0].time) /
          Math.max(1, frames[frames.length - 1].time - frames[0].time)) *
          Math.PI * 2;
        const angle = Math.sin(phase + phaseOffset) * amplitude;
        const offset = new THREE.Quaternion().setFromAxisAngle(localAxis, angle);
        const rotation = rest.quaternion.clone().multiply(offset).normalize();

        times.push((frame.time - frames[0].time) / 30);
        values.push(rotation.x, rotation.y, rotation.z, rotation.w);
      }

      return new THREE.QuaternionKeyframeTrack(
        bone.name + '.quaternion',
        times,
        values
      );
    };

    const makeHipBobTrack = (bone) => {
      if (!bone) return null;
      const rest = bindPose.get(bone.uuid);
      if (!rest) return null;

      const times = [];
      const values = [];
      for (const frame of frames) {
        const phase = ((frame.time - frames[0].time) /
          Math.max(1, frames[frames.length - 1].time - frames[0].time)) *
          Math.PI * 2;
        times.push((frame.time - frames[0].time) / 30);
        values.push(
          rest.position.x,
          rest.position.y + Math.sin(phase * 2) * 0.006,
          rest.position.z
        );
      }

      return new THREE.VectorKeyframeTrack(
        bone.name + '.position',
        times,
        values
      );
    };

    const bodyTracks = [
      makeBodyRotationTrack(getBone('hips'), [0, 0, 1], 0.012),
      makeBodyRotationTrack(getBone('spine'), [1, 0, 0], 0.018),
      makeBodyRotationTrack(getBone('spine1'), [1, 0, 0], 0.014, 0.18),
      makeBodyRotationTrack(chest, [1, 0, 0], 0.012, 0.3),
      makeBodyRotationTrack(getBone('neck'), [0, 0, 1], 0.008, Math.PI),
      makeBodyRotationTrack(getBone('head'), [0, 1, 0], 0.009, Math.PI),
      // Small alternating weight shifts; feet remain almost planted.
      makeBodyRotationTrack(getBone('leftupleg'), [1, 0, 0], 0.018),
      makeBodyRotationTrack(getBone('rightupleg'), [1, 0, 0], 0.018, Math.PI),
      makeBodyRotationTrack(getBone('leftleg'), [1, 0, 0], 0.012, 0.25),
      makeBodyRotationTrack(getBone('rightleg'), [1, 0, 0], 0.012, Math.PI + 0.25),
      makeBodyRotationTrack(getBone('leftfoot'), [1, 0, 0], 0.006, Math.PI),
      makeBodyRotationTrack(getBone('rightfoot'), [1, 0, 0], 0.006),
      makeHipBobTrack(getBone('hips'))
    ].filter(Boolean);

    const tracks = [...leftArm.tracks, ...rightArm.tracks, ...bodyTracks];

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

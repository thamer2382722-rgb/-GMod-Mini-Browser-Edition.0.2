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

    // Capture the target rig's bind-pose world transforms. Retargeting by
    // raw Euler/quaternion values fails when the source and target rigs have
    // different local bone axes. Instead, align each target bone's actual
    // child-joint direction with the corresponding SMD joint direction.
    characterRoot.updateMatrixWorld(true);
    const targetRest = new Map();
    for (const entry of resolved) {
      const bone = entry.bone;
      const worldPosition = bone.getWorldPosition(new THREE.Vector3());
      const worldQuaternion = bone.getWorldQuaternion(new THREE.Quaternion());
      targetRest.set(entry.boneId, { worldPosition, worldQuaternion });
    }

    const targetBySourceId = new Map(resolved.map((entry) => [entry.boneId, entry]));
    const childBySourceId = new Map();
    for (const [childId, sourceNode] of nodes) {
      if (targetBySourceId.has(childId) && targetBySourceId.has(sourceNode.parent)) {
        childBySourceId.set(sourceNode.parent, childId);
      }
    }

    const sourceWorldTransforms = (frame) => {
      const worldMatrices = new Map();
      const positions = new Map();
      const buildWorld = (boneId) => {
        if (worldMatrices.has(boneId)) return worldMatrices.get(boneId);
        const pose = frame.bones.get(boneId);
        if (!pose) return null;
        // Source RadianEuler stores yaw/pitch/roll in X/Y/Z order; reproduce
        // Valve's AngleQuaternion composition (yaw * pitch * roll).
        const euler = new THREE.Euler(pose[5], pose[4], pose[3], 'ZYX');
        const quaternion = new THREE.Quaternion().setFromEuler(euler);
        const local = new THREE.Matrix4().compose(
          new THREE.Vector3(pose[0], pose[1], pose[2]),
          quaternion,
          new THREE.Vector3(1, 1, 1)
        );
        const parentId = nodes.get(boneId)?.parent;
        const parentWorld = parentId >= 0 ? buildWorld(parentId) : null;
        const world = parentWorld ? parentWorld.clone().multiply(local) : local;
        worldMatrices.set(boneId, world);
        positions.set(
          boneId,
          new THREE.Vector3().setFromMatrixPosition(world).applyMatrix4(SOURCE_TO_GLTF)
        );
        return world;
      };
      for (const boneId of nodes.keys()) buildWorld(boneId);
      return { positions, matrices: worldMatrices };
    };

    // The Source SMD and the custom GLB do not share the same model-space
    // origin or torso orientation. Align their chest frames first; otherwise
    // a perfectly valid Source arm pose is applied sideways/upward on the GLB.
    const sourceChestId = [...nodes].find(([, node]) =>
      canonicalBoneName(node.name) === 'chest'
    )?.[0];
    const targetChest = boneByCanonicalName.get('chest');
    if (sourceChestId == null || !targetChest) {
      throw new Error('Could not align the SMD torso root with the character chest bone.');
    }

    const firstSourceTransforms = sourceWorldTransforms(frames[0]);
    const sourceChestMatrix = firstSourceTransforms.matrices.get(sourceChestId);
    const sourceChestPosition = firstSourceTransforms.positions.get(sourceChestId);
    const sourceChestQuaternion = new THREE.Quaternion();
    sourceChestMatrix.decompose(
      new THREE.Vector3(),
      sourceChestQuaternion,
      new THREE.Vector3()
    );
    const convertedSourceChestQuaternion = sourceBasis.clone()
      .multiply(sourceChestQuaternion)
      .multiply(inverseSourceBasis).normalize();
    const targetChestQuaternion = targetChest.getWorldQuaternion(new THREE.Quaternion());
    const targetChestPosition = targetChest.getWorldPosition(new THREE.Vector3());
    const torsoAlignment = targetChestQuaternion.clone()
      .multiply(convertedSourceChestQuaternion.invert()).normalize();

    const alignSourcePositions = (rawPositions) => {
      const aligned = new Map();
      for (const [boneId, position] of rawPositions) {
        aligned.set(
          boneId,
          position.clone().sub(sourceChestPosition)
            .applyQuaternion(torsoAlignment).add(targetChestPosition)
        );
      }
      return aligned;
    };

    const frameRate = 30;
    const orderedEntries = [...resolved].sort((a, b) => a.boneId - b.boneId);
    const trackData = new Map(orderedEntries.map((entry) => [entry.boneId, {
      times: [],
      rotations: []
    }]));

    // Process one complete source frame at a time so child bones always use
    // their parent's orientation from the same frame, not the previous frame.
    for (const frame of frames) {
      const sourceTransforms = sourceWorldTransforms(frame);
      const sourcePositions = alignSourcePositions(sourceTransforms.positions);
      const desiredWorldBySourceId = new Map();

      for (const entry of orderedEntries) {
        const { boneId, bone, sourceParentId } = entry;
        const rest = targetRest.get(boneId);
        const childId = childBySourceId.get(boneId);
        const childEntry = childId == null ? null : targetBySourceId.get(childId);
        const childRest = childEntry ? targetRest.get(childId) : null;
        if (!frame.bones.has(boneId) || (childId != null && !frame.bones.has(childId))) continue;

        let desiredWorldQuaternion = rest.worldQuaternion.clone();
        if (childId != null && childRest) {
          const sourceStart = sourcePositions.get(boneId);
          const sourceEnd = sourcePositions.get(childId);
          if (sourceStart && sourceEnd) {
            const desiredDirection = sourceEnd.clone().sub(sourceStart).normalize();
            const restDirection = childRest.worldPosition.clone()
              .sub(rest.worldPosition).normalize();
            if (desiredDirection.lengthSq() > 0.5 && restDirection.lengthSq() > 0.5) {
              const align = new THREE.Quaternion().setFromUnitVectors(
                restDirection,
                desiredDirection
              );
              desiredWorldQuaternion = align.multiply(rest.worldQuaternion.clone()).normalize();
            }
          }
        }

        const parentEntry = targetBySourceId.get(sourceParentId);
        const parentBone = bone.parent;
        const parentRestQuaternion = parentBone
          ? parentBone.getWorldQuaternion(new THREE.Quaternion())
          : new THREE.Quaternion();
        const parentWorldQuaternion = parentEntry
          ? (desiredWorldBySourceId.get(sourceParentId) || parentRestQuaternion)
          : parentRestQuaternion;
        const localQuaternion = parentWorldQuaternion.clone().invert()
          .multiply(desiredWorldQuaternion).normalize();

        desiredWorldBySourceId.set(boneId, desiredWorldQuaternion.clone());
        const data = trackData.get(boneId);
        data.times.push((frame.time - frames[0].time) / frameRate);
        data.rotations.push(
          localQuaternion.x,
          localQuaternion.y,
          localQuaternion.z,
          localQuaternion.w
        );
      }
    }

    const tracks = [];
    for (const entry of orderedEntries) {
      const data = trackData.get(entry.boneId);
      if (data.times.length < 2) continue;
      tracks.push(new THREE.QuaternionKeyframeTrack(
        entry.bone.name + '.quaternion', data.times, data.rotations
      ));
    }
    if (tracks.length < 8) {
      throw new Error('Matched SMD bones did not produce enough upper-body animation tracks.');
    }

    const duration = Math.max(...tracks[0].times);
    const clip = new THREE.AnimationClip('gravgun_idle', duration, tracks);

    const firstSourcePositions = alignSourcePositions(firstSourceTransforms.positions);
    clip.userData = clip.userData || {};
    clip.userData.retargetDebug = orderedEntries.map((entry) => {
      const rest = targetRest.get(entry.boneId);
      const childId = childBySourceId.get(entry.boneId);
      const childRest = childId == null ? null : targetRest.get(childId);
      const sourceStart = firstSourcePositions.get(entry.boneId);
      const sourceEnd = childId == null ? null : firstSourcePositions.get(childId);
      return {
        sourceBone: entry.sourceName,
        sourceParent: nodes.get(entry.sourceParentId)?.name || null,
        targetBone: entry.bone.name,
        targetParent: entry.bone.parent?.name || null,
        sourceJoint: sourceStart?.toArray() || null,
        sourceChildJoint: sourceEnd?.toArray() || null,
        targetJoint: rest.worldPosition.toArray(),
        targetChildJoint: childRest?.worldPosition.toArray() || null
      };
    });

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

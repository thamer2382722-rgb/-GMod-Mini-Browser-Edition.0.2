// Articulated ragdoll for a ValveBiped GLB, built from the model's Source .phy.
import * as THREE from 'three';

const INCH = 0.0254;
const WORLD_GROUP = 15; // parts use collision bits 0-14
const LIMIT_STIFFNESS = 10, JOINT_DAMPING = 3;
const LEAF_SLACK = Math.PI / 6;
const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
// The GLB export turned every bone's axes Z-up to Y-up: (x, y, z) -> (x, z, -y).
const toModel = ([x, y, z]) => new THREE.Vector3(x, z, -y);

/** Binds a parsed .phy to a loaded model. Returns null when a bone is missing. */
export function prepareRagdoll(model, phy) {
  let skinned = null;
  model.traverse((object) => { if (object.isSkinnedMesh && !skinned) skinned = object; });
  if (!skinned) return null;
  const { bones, boneInverses } = skinned.skeleton;
  const byName = new Map(bones.map((bone, index) => [key(bone.name), index]));
  const parts = [];
  for (const solid of phy.solids) {
    const index = byName.get(key(solid.name));
    if (index === undefined) return null;
    const bind = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().extractRotation(boneInverses[index].clone().invert()));
    parts.push({ solid, bone: bones[index], bind });
  }
  // Every mesh has its own skeleton wrapper around the same bones.
  return { model, bones, parts, joints: phy.joints, pairs: phy.pairs };
}

// Turn a body about the joint, not its own centre, so the joint solver keeps the change.
function turnAbout(body, anchor, change, spin) {
  const arm = new THREE.Vector3().copy(body.worldCom()).sub(anchor);
  body.setLinvel(new THREE.Vector3().copy(body.linvel()).add(change.clone().cross(arm)), false);
  body.setAngvel(spin.add(change), false);
}

export class SourceRagdoll {
  constructor(RAPIER, world, rig, { velocity = new THREE.Vector3(), floorY = null } = {}) {
    Object.assign(this, { RAPIER, world, rig });
    rig.model.updateWorldMatrix(true, true);
    // Everything needed to hand the skeleton back to the animations.
    this.saved = rig.bones.map((bone) => [bone, bone.position.clone(), bone.quaternion.clone()]);
    this.culled = [];
    rig.model.traverse((object) => {
      if (object.isSkinnedMesh) { this.culled.push([object, object.frustumCulled]); object.frustumCulled = false; }
    });

    const masks = rig.parts.map(() => 1 << WORLD_GROUP);
    for (const [a, b] of rig.pairs) { masks[a] |= 1 << b; masks[b] |= 1 << a; }

    let lowest = Infinity;
    const states = rig.parts.map(({ solid, bone }) => {
      const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
      bone.matrixWorld.decompose(position, quaternion, scale);
      // At the bind pose every body has the same rotation; bone = body * bind.
      const bind = rig.parts.find((part) => part.bone === bone).bind;
      quaternion.multiply(bind.clone().invert());
      const hulls = solid.hulls.map(({ vertices }) => {
        const points = new Float32Array(vertices.length * 3);
        vertices.forEach((vertex, i) => {
          const local = toModel(vertex).multiplyScalar(INCH * scale.x).applyQuaternion(bind);
          local.toArray(points, i * 3);
          lowest = Math.min(lowest, local.applyQuaternion(quaternion).add(position).y);
        });
        return points;
      });
      return { position, quaternion, hulls };
    });
    // Parts that start below the ground would be pushed through it.
    const lift = floorY !== null && lowest < floorY + 0.01 ? floorY + 0.01 - lowest : 0;

    this.parts = rig.parts.map((part, i) => {
      const { position, quaternion, hulls } = states[i];
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y + lift, position.z)
        .setRotation(quaternion)
        .setLinvel(velocity.x, velocity.y, velocity.z)
        .setLinearDamping(part.solid.damping + 0.05)
        .setAngularDamping(part.solid.rotdamping)
        .setCcdEnabled(true));
      for (const points of hulls) {
        const collider = RAPIER.ColliderDesc.convexHull(points);
        if (!collider) throw new Error('Bad collision hull for ' + part.solid.name);
        world.createCollider(collider
          .setMass(part.solid.mass / hulls.length)
          .setFriction(0.8).setRestitution(0.05)
          .setCollisionGroups(((1 << i) << 16 | masks[i]) >>> 0), body);
      }
      return { ...part, body, hulls: hulls };
    });

    this.joints = rig.joints.map((limit) => {
      const parent = this.parts[limit.parent], child = this.parts[limit.child];
      const at = (body) => new THREE.Vector3().copy(body.translation());
      const inverse = new THREE.Quaternion().copy(parent.body.rotation()).invert();
      const anchor = at(child.body).sub(at(parent.body)).applyQuaternion(inverse);
      // Knees and elbows turn about one axis only (Source z): a true hinge.
      const hinge = [0, 1].every((i) => limit.min[i] === 0 && limit.max[i] === 0);
      const origin = { x: 0, y: 0, z: 0 };
      const data = hinge
        ? RAPIER.JointData.revolute(anchor, origin, toModel([0, 0, 1]).applyQuaternion(child.bind))
        : RAPIER.JointData.spherical(anchor, origin);
      const joint = world.createImpulseJoint(data, parent.body, child.body, true);
      if (hinge) joint.setLimits(THREE.MathUtils.degToRad(limit.min[2]), THREE.MathUtils.degToRad(limit.max[2]));
      const leaf = !rig.joints.some((other) => other.parent === limit.child);
      return { parent, child, anchor, hinge, leaf, min: limit.min, max: limit.max };
    });

    // Parents are written before children.
    const depth = (bone) => { let n = 0; while (bone.parent) { bone = bone.parent; n++; } return n; };
    this.order = [...this.parts].sort((a, b) => depth(a.bone) - depth(b.bone));
  }

  /** Degrees past the .phy limit, in the joint's Source axes, plus the rotation back. */
  excess(joint) {
    const parent = new THREE.Quaternion().copy(joint.parent.body.rotation());
    const child = new THREE.Quaternion().copy(joint.child.body.rotation());
    // Child rotation relative to the parent, seen in the child bone's bind axes.
    const bind = joint.child.bind;
    const delta = bind.clone().invert().multiply(parent.invert().multiply(child)).multiply(bind);
    if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
    const sine = Math.hypot(delta.x, delta.y, delta.z);
    const scale = sine < 1e-6 ? 0 : THREE.MathUtils.radToDeg(2 * Math.atan2(sine, delta.w)) / sine;
    const angles = [delta.x * scale, -delta.z * scale, delta.y * scale];
    const over = angles.map((angle, i) => angle - Math.min(joint.max[i], Math.max(joint.min[i], angle)));
    return { over, world: toModel(over).multiplyScalar(Math.PI / 180).applyQuaternion(child.multiply(bind)) };
  }

  /** Call before each physics step: joint limits and a little joint friction. */
  step(dt) {
    // Once the fall is over, damp the last twitches and let the body sleep.
    this.age = (this.age || 0) + dt;
    if (this.age > 3 && !this.calmed) {
      this.calmed = true;
      for (const { body } of this.parts) { body.setLinearDamping(2); body.setAngularDamping(8); }
    }
    if (this.age > 6 && !this.slept) {
      this.slept = true;
      for (const { body } of this.parts) body.sleep(); // a touch from a prop wakes it
    }
    for (const joint of this.joints) {
      const parent = joint.parent.body, child = joint.child.body;
      if (this.slept || (parent.isSleeping() && child.isSleeping())) continue;
      const share = parent.mass() / (parent.mass() + child.mass());
      const spinP = new THREE.Vector3().copy(parent.angvel()), spinC = new THREE.Vector3().copy(child.angvel());
      const relative = spinC.clone().sub(spinP);
      const change = relative.clone().multiplyScalar(-Math.min(1, JOINT_DAMPING * dt));
      const error = joint.hinge ? new THREE.Vector3() : this.excess(joint).world;
      const size = error.length();
      // Feet, hands and head are too light to win against the floor through
      // velocity alone, so turn them back directly (their origin is the joint).
      if (joint.leaf && size > LEAF_SLACK) {
        const back = new THREE.Quaternion().setFromAxisAngle(
          error.clone().divideScalar(size), -Math.min(size - LEAF_SLACK, 0.05));
        child.setRotation(back.multiply(new THREE.Quaternion().copy(child.rotation())), false);
      }
      if (size > 0.001) {
        const axis = error.divideScalar(size);
        const speed = relative.add(change).dot(axis), wanted = -Math.min(LIMIT_STIFFNESS * size, 6);
        if (speed > wanted) change.addScaledVector(axis, wanted - speed);
      }
      const anchor = new THREE.Vector3().copy(child.translation());
      turnAbout(child, anchor, change.clone().multiplyScalar(share), spinC);
      turnAbout(parent, anchor, change.multiplyScalar(share - 1), spinP);
    }
  }

  /** Copies the bodies onto the bones. Unsimulated bones keep their last pose. */
  sync() {
    for (const { bone, body, bind } of this.order) {
      bone.parent.updateWorldMatrix(true, false);
      if (/pelvis$/i.test(bone.name)) bone.position.copy(bone.parent.worldToLocal(new THREE.Vector3().copy(body.translation())));
      bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
        .multiply(new THREE.Quaternion().copy(body.rotation()).multiply(bind)));
      bone.updateMatrixWorld(true);
    }
  }

  get pelvis() { return this.parts[0].body.translation(); }

  dispose() {
    for (const { body } of this.parts) this.world.removeRigidBody(body); // removes its joints too
    for (const [bone, position, quaternion] of this.saved) { bone.position.copy(position); bone.quaternion.copy(quaternion); }
    for (const [mesh, culled] of this.culled) mesh.frustumCulled = culled;
    this.parts = this.joints = this.order = [];
  }
}

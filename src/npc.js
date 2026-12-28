// Citizen NPCs: wander, flee when hit, and use the same map collision as the player.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { integrateCharacter } from './character-loader.js';
import { retargetSharedAnimations } from './source-anim-retarget.js?v=4';

const WALK = 1.6, RUN = 6.5, GRAVITY = 19, FLEE_SECONDS = 6;
// Female 01 wears the default player model.
export const NPC_MODELS = {
  male_07: './public/models/male_07.glb',
  female_01: './public/models/character_rigged.glb'
};
const loader = new GLTFLoader();

/** Spawns a citizen at `position`; yawOffset is the same model turn the player uses. */
export async function createNpc(RAPIER, world, scene, type, position, yawOffset) {
  const gltf = await loader.loadAsync(NPC_MODELS[type]);
  const group = new THREE.Group();
  group.position.copy(position);
  integrateCharacter(group, gltf.scene, [], 1.8, yawOffset);
  gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; } });
  const clips = await retargetSharedAnimations(gltf.scene);
  const mixer = new THREE.AnimationMixer(gltf.scene);
  // A kinematic capsule lets physics props bounce off the NPC.
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
    .setTranslation(position.x, position.y + 0.9, position.z));
  world.createCollider(RAPIER.ColliderDesc.capsule(0.6, 0.3), body);
  scene.add(group);
  return { type, group, mixer, clips, body, state: 'idle', timer: 1, heading: 0,
    vy: 0, action: null, spawn: position.clone() };
}

export function removeNpc(world, npc) {
  npc.group.removeFromParent();
  try { world.removeRigidBody(npc.body); } catch { /* world already rebuilt */ }
}

/** Scare the NPC away from `from`, with a small physical hop. */
export function hitNpc(npc, from) {
  npc.state = 'flee';
  npc.timer = FLEE_SECONDS;
  npc.heading = Math.atan2(npc.group.position.x - from.x, npc.group.position.z - from.z);
  if (npc.vy === 0) npc.vy = 3.5;
}

/** Ray test against each NPC's body; returns the nearest NPC or null. */
export function pickNpc(npcs, ray, maxDistance) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), on = new THREE.Vector3();
  let best = null, bestAt = maxDistance;
  for (const npc of npcs) {
    a.copy(npc.group.position).y += 0.25;
    b.copy(npc.group.position).y += 1.65;
    if (ray.distanceSqToSegment(a, b, on) > 0.4 * 0.4) continue;
    const at = on.distanceTo(ray.origin);
    if (at < bestAt) { best = npc; bestAt = at; }
  }
  return best;
}

function play(npc, name) {
  const clip = npc.clips?.[name];
  if (!clip) return;
  const next = npc.mixer.clipAction(clip);
  if (next === npc.action) return;
  next.reset().fadeIn(0.2).play();
  npc.action?.fadeOut(0.2);
  npc.action = next;
}

export function updateNpc(npc, dt, map, others, props = []) {
  const p = npc.group.position;
  for (const prop of props) {
    const v = prop.body.linvel(), t = prop.body.translation();
    if (Math.hypot(v.x, v.y, v.z) > 3 && Math.hypot(t.x - p.x, t.z - p.z) < 0.9
      && t.y > p.y - 0.3 && t.y < p.y + 2.1) hitNpc(npc, t);
  }

  npc.timer -= dt;
  if (npc.timer <= 0) {
    npc.state = npc.state === 'idle' ? 'walk' : 'idle';
    npc.timer = 1.5 + Math.random() * 3.5;
    if (npc.state === 'walk') npc.heading = Math.random() * Math.PI * 2;
  }

  const speed = npc.state === 'flee' ? RUN : npc.state === 'walk' ? WALK : 0;
  let dx = Math.sin(npc.heading) * speed * dt;
  let dz = Math.cos(npc.heading) * speed * dt;
  if (speed) {
    const [sx, sz] = map.slide(p, dx, dz);
    // Turn away from walls, and from drops while calmly walking.
    const ahead = map.groundHeight(p.x + Math.sin(npc.heading) * 0.8, p.y, p.z + Math.cos(npc.heading) * 0.8, 1);
    const drop = npc.state === 'walk' && (ahead === null || p.y - ahead > 1);
    if (drop || Math.hypot(sx, sz) < Math.hypot(dx, dz) * 0.4) {
      npc.heading += Math.PI / 2 + Math.random() * Math.PI;
    }
    dx = drop ? 0 : sx;
    dz = drop ? 0 : sz;
  }
  p.x += dx;
  p.z += dz;

  // Stay solid against the player and other citizens.
  for (const o of others) {
    const away = Math.hypot(p.x - o.x, p.z - o.z);
    if (o === p || away >= 0.7 || Math.abs(p.y - o.y) > 1.8) continue;
    const nx = away > 0.001 ? (p.x - o.x) / away : Math.random() - 0.5;
    const nz = away > 0.001 ? (p.z - o.z) / away : Math.random() - 0.5;
    const [px, pz] = map.slide(p, nx * (0.7 - away), nz * (0.7 - away));
    p.x += px; p.z += pz;
  }

  // Gravity and ground, as for the player.
  const floor = map.groundHeight(p.x, p.y, p.z, 1);
  const grounded = npc.vy <= 0 && floor !== null && p.y - floor < 0.45;
  npc.vy = grounded ? 0 : npc.vy - GRAVITY * dt;
  p.y = grounded ? floor : p.y + npc.vy * dt;
  if (!grounded && npc.vy < 0 && floor !== null && p.y < floor) { p.y = floor; npc.vy = 0; }
  if (p.y < npc.spawn.y - 60) { p.copy(npc.spawn); npc.vy = 0; }

  if (speed) npc.group.rotation.y = Math.atan2(-Math.sin(npc.heading), -Math.cos(npc.heading));
  play(npc, npc.state === 'flee' ? 'run' : npc.state === 'walk' ? 'walk' : 'idle');
  npc.mixer.update(dt);
  npc.body.setNextKinematicTranslation({ x: p.x, y: p.y + 0.9, z: p.z });
}

// Citizen NPCs: wander, notice the player, step back when touched, flee when hit,
// and use the same map collision as the player.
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
    wary: 0, rethink: 0, looked: 0, held: false, holdAt: new THREE.Vector3(), vy: 0, action: null, spawn: position.clone() };
}

export function removeNpc(world, npc) {
  npc.group.removeFromParent();
  try { world.removeRigidBody(npc.body); } catch { /* world already rebuilt */ }
}

/** Scare the NPC: it runs, with a small physical hop, and stays wary afterwards. */
export function hitNpc(npc) {
  if (npc.held) return;
  npc.state = 'flee';
  npc.timer = FLEE_SECONDS;
  npc.rethink = 0;
  npc.wary = 25;
  if (npc.vy === 0) npc.vy = 3.5;
}

// The open direction closest to `wanted`: probes a few metres for walls and drops.
function clearHeading(npc, map, wanted) {
  const p = npc.group.position;
  let best = wanted, bestScore = -Infinity;
  for (const turn of [0, 0.5, -0.5, 1.1, -1.1, 1.8, -1.8, 2.6, -2.6, Math.PI]) {
    const h = wanted + turn, step = { x: Math.sin(h), z: Math.cos(h) };
    const probe = p.clone();
    let clear = 0;
    while (clear < 5) {
      const [sx, sz] = map.slide(probe, step.x, step.z);
      const floor = map.groundHeight(probe.x + sx, probe.y, probe.z + sz, 1);
      if (Math.hypot(sx, sz) < 0.8 || floor === null || probe.y - floor > 1) break;
      probe.set(probe.x + sx, floor, probe.z + sz);
      clear++;
    }
    const score = clear - Math.abs(turn) * 0.6;
    if (score > bestScore) { best = h; bestScore = score; }
  }
  return best;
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
  if (npc.held) {
    // Carried by the physics gun: follow the aim point, still stopped by walls.
    const k = Math.min(1, dt * 10);
    const [sx, sz] = map.slide(p, (npc.holdAt.x - p.x) * k, (npc.holdAt.z - p.z) * k);
    p.x += sx; p.z += sz;
    const under = map.groundHeight(p.x, p.y, p.z, 1);
    p.y += (npc.holdAt.y - 0.9 - p.y) * k;
    if (under !== null && p.y < under) p.y = under;
    npc.vy = 0;
    npc.state = 'idle';
    npc.timer = 1;
    finish(npc, dt, 'idle');
    return;
  }

  for (const prop of props) {
    const v = prop.body.linvel(), t = prop.body.translation();
    if (Math.hypot(v.x, v.y, v.z) > 3 && Math.hypot(t.x - p.x, t.z - p.z) < 0.9
      && t.y > p.y - 0.3 && t.y < p.y + 2.1) hitNpc(npc);
  }

  const player = others[0];
  const near = Math.abs(p.y - player.y) < 1.8 ? Math.hypot(player.x - p.x, player.z - p.z) : Infinity;
  const toPlayer = Math.atan2(player.x - p.x, player.z - p.z);
  npc.timer -= dt;
  npc.rethink -= dt;
  npc.wary = Math.max(0, npc.wary - dt);

  if (npc.state !== 'flee') {
    // Touched (or approached after being hit): step back while facing the player.
    if (near < (npc.wary ? 4 : 0.9)) {
      npc.state = 'retreat';
      npc.timer = 0.7;
    } else if (near < 3.5 && !npc.looked && npc.state !== 'retreat') {
      npc.state = 'watch';
      npc.timer = npc.looked = 2.5;
    } else if (near > 6) npc.looked = 0;
  }

  if (npc.timer <= 0) {
    if (npc.state === 'idle') {
      npc.state = 'walk';
      npc.timer = 3 + Math.random() * 4;
      // Wander, but drift back when far from home.
      const home = Math.hypot(npc.spawn.x - p.x, npc.spawn.z - p.z) > 20;
      npc.heading = clearHeading(npc, map, home ? Math.atan2(npc.spawn.x - p.x, npc.spawn.z - p.z)
        : Math.random() * Math.PI * 2);
    } else {
      npc.state = 'idle';
      npc.timer = 1 + Math.random() * 3;
    }
  }

  let speed = 0, move = npc.heading, face = null;
  if (npc.state === 'walk' || npc.state === 'flee') {
    speed = npc.state === 'flee' ? RUN : WALK;
    if (npc.rethink <= 0) {
      npc.rethink = 0.35;
      npc.heading = clearHeading(npc, map, npc.state === 'flee' ? toPlayer + Math.PI : npc.heading);
    }
    move = face = npc.heading;
  } else if (npc.state === 'retreat') {
    speed = WALK;
    move = toPlayer + Math.PI;
    face = toPlayer;
  } else if (npc.state === 'watch') face = toPlayer;

  if (speed) {
    const [sx, sz] = map.slide(p, Math.sin(move) * speed * dt, Math.cos(move) * speed * dt);
    const floor = map.groundHeight(p.x + sx, p.y, p.z + sz, 1);
    // Never stroll off a ledge; running in panic may.
    if (npc.state === 'flee' || (floor !== null && p.y - floor <= 1)) { p.x += sx; p.z += sz; }
    else npc.rethink = 0;
  }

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

  if (face !== null) npc.group.rotation.y = Math.atan2(-Math.sin(face), -Math.cos(face));
  finish(npc, dt, npc.state === 'flee' ? 'run' : speed ? 'walk' : 'idle', npc.state === 'retreat' ? -1 : 1);
}

function finish(npc, dt, clip, direction = 1) {
  play(npc, clip);
  if (npc.action) npc.action.timeScale = direction; // -1 plays the walk backwards
  npc.mixer.update(dt);
  const p = npc.group.position;
  npc.body.setNextKinematicTranslation({ x: p.x, y: p.y + 0.9, z: p.z });
}

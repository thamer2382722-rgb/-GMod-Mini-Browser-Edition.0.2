
// map-loader.js
// Loads the converted gm_flatgrass_ramped map.
// Visual surfaces render from both sides.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createRayGrid, splitForCulling } from './map-grid.js?v=1';

export async function loadFlatgrassMap(
  scene,
  { base = './public/maps/', renderer = null } = {}
) {
  const loader = new GLTFLoader();

  let timeoutId;
  const mapLoadTimeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Map files did not finish downloading within 25 seconds. Check the map asset connection.')), 25000);
  });

  const mapFilesPromise = Promise.all([
    loader.loadAsync(base + 'flatgrass_visual.glb'),
    loader.loadAsync(base + 'flatgrass_collision.glb'),
    fetch(base + 'flatgrass_spawns.json').then((r) => {
      if (!r.ok) {
        throw new Error('Could not load flatgrass_spawns.json');
      }
      return r.json();
    })
  ]);

  let visual, collision, info;
  try {
    [visual, collision, info] = await Promise.race([mapFilesPromise, mapLoadTimeout]);
  } finally {
    clearTimeout(timeoutId);
  }

  // ---- VISUAL MAP ----
  splitForCulling(visual.scene);

  const aniso = renderer
    ? Math.min(4, renderer.capabilities.getMaxAnisotropy())
    : 1;

  visual.scene.traverse((o) => {
    if (!o.isMesh) return;

    o.receiveShadow = true;
    o.castShadow = true;

    const materials = Array.isArray(o.material)
      ? o.material
      : [o.material];

    for (const material of materials) {
      if (!material) continue;

      material.side = THREE.DoubleSide;
      material.needsUpdate = true;

      if (material.map) {
        material.map.anisotropy = aniso;
      }
    }
  });

  scene.add(visual.scene);

  // Add a shallow water ring beyond the converted Flatgrass map boundary.
  // The inner cut-out keeps water off the playable grass and ramp surfaces.
  const waterShape = new THREE.Shape();
  waterShape.moveTo(-560, -560);
  waterShape.lineTo(560, -560);
  waterShape.lineTo(560, 560);
  waterShape.lineTo(-560, 560);
  waterShape.closePath();

  const landCutout = new THREE.Path();
  landCutout.moveTo(-390, -390);
  landCutout.lineTo(-390, 390);
  landCutout.lineTo(390, 390);
  landCutout.lineTo(390, -390);
  landCutout.closePath();
  waterShape.holes.push(landCutout);

  const waterMaterial = new THREE.MeshStandardMaterial({
    name: 'gmod_water_surface',
    color: 0x287f9c,
    roughness: 0.24,
    metalness: 0.12,
    emissive: 0x063044,
    emissiveIntensity: 0.22,
    side: THREE.DoubleSide
  });
  const waterSurface = new THREE.Mesh(
    new THREE.ShapeGeometry(waterShape),
    waterMaterial
  );
  waterSurface.name = 'gmod_water_surface';
  waterSurface.rotation.x = -Math.PI / 2;
  waterSurface.position.y = 12.55;
  waterSurface.receiveShadow = true;
  visual.scene.add(waterSurface);

  // ---- COLLISION MAP ----
  // Invisible collision geometry.

  const collisionMeshes = [];

  collision.scene.traverse((o) => {
    if (!o.isMesh) return;

    o.material = new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide
    });

    collisionMeshes.push(o);
  });

  collision.scene.updateMatrixWorld(true);
  const cast = createRayGrid(collisionMeshes);
  const ray = new THREE.Raycaster();

  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const wallNormal = new THREE.Vector3();

  // Find the floor below the player.

  function groundHeight(x, y, z, stepUp = 0.6) {
    origin.set(x, y + stepUp, z);

    ray.set(origin, down);

    const hits = cast(ray.ray, 2000);

    return hits.length ? hits[0].point.y : null;
  }

  // Prevent the player from walking through walls.

  const RAY_HEIGHTS = [0.35, 1.0, 1.6];
  const RADIUS = 0.35;

  function slide(position, dx, dz) {
    const len = Math.hypot(dx, dz);

    if (len < 1e-6) {
      return [dx, dz];
    }

    dir.set(dx / len, 0, dz / len);

    for (const h of RAY_HEIGHTS) {
      origin.set(
        position.x,
        position.y + h,
        position.z
      );

      ray.set(origin, dir);

      const hit = cast(ray.ray, len + RADIUS)[0];

      if (!hit) continue;

      wallNormal.copy(hit.normal);

      if (wallNormal.dot(dir) > 0) {
        wallNormal.negate();
      }

      if (wallNormal.y > 0.7) continue;

      wallNormal.y = 0;

      if (wallNormal.lengthSq() < 1e-6) continue;

      wallNormal.normalize();

      const into =
        dx * wallNormal.x +
        dz * wallNormal.z;

      if (into < 0) {
        dx -= into * wallNormal.x;
        dz -= into * wallNormal.z;
      }
    }

    return [dx, dz];
  }

  // ---- SPAWN INFORMATION ----

  const first = info.spawns[0];

  return {
    visual: visual.scene,
    collisionMeshes,
    spawns: info.spawns,

    spawn: {
      classname: first.classname,
      position: new THREE.Vector3(...first.position),
      yaw: first.yaw
    },

    groundHeight,
    slide
  };
}


// Loads the single-file converted gm_construct.glb.
export async function loadConstructMap(
  scene,
  { base = './public/maps/', renderer = null } = {}
) {
  const gltf = await new GLTFLoader().loadAsync(base + 'gm_construct.glb');
  return mapFromScene(scene, gltf.scene, { id: 'construct', renderer });
}

// Any visual scene in metres, Y up, whose visible meshes are also its collision.
export function mapFromScene(scene, visual, { id, renderer = null, spawn = null }) {
  const aniso = renderer
    ? Math.min(4, renderer.capabilities.getMaxAnisotropy())
    : 1;
  const collisionMeshes = [];
  splitForCulling(visual);

  visual.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    if (!object.userData.noCollide) collisionMeshes.push(object);

    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    for (const material of materials) {
      if (!material) continue;
      material.side = THREE.DoubleSide;
      material.needsUpdate = true;
      if (material.map) material.map.anisotropy = aniso;
    }
  });

  if (!collisionMeshes.length) {
    throw new Error('The map contains no mesh geometry.');
  }

  scene.add(visual);
  visual.updateMatrixWorld(true);

  const bounds = new THREE.Box3().setFromObject(visual);
  if (bounds.isEmpty()) {
    scene.remove(visual);
    throw new Error('Could not calculate the map bounds.');
  }

  // Find a real walkable surface near the center of the converted map.
  // The lowest vertex may belong to an underside or decorative object, so
  // never use bounds.min.y as the player spawn height.
  const centerX = (bounds.min.x + bounds.max.x) * 0.5;
  const centerZ = (bounds.min.z + bounds.max.z) * 0.5;
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  const RAY_HEIGHTS = [0.35, 1.0, 1.6];
  const RADIUS = 0.35;

  function isWalkableHit(hit) {
    if (!hit.face) return false;
    normal.copy(hit.face.normal);
    normalMatrix.getNormalMatrix(hit.object.matrixWorld);
    normal.applyMatrix3(normalMatrix).normalize();
    return normal.y > 0.55;
  }

  function findTopSurface(x, z) {
    origin.set(x, bounds.max.y + Math.max(100, bounds.max.y - bounds.min.y), z);
    ray.set(origin, down);
    ray.near = 0;
    ray.far = Math.max(4000, (bounds.max.y - bounds.min.y) * 3 + 200);
    const hits = ray.intersectObjects(collisionMeshes, false);
    return hits.find(isWalkableHit) || null;
  }

  // Try the map center first, then nearby points in case the center is
  // occupied by a hole, a building, or a non-walkable surface.
  let spawnHit = null;
  let spawnX = centerX;
  let spawnZ = centerZ;
  for (let ring = 0; !spawn && ring <= 8 && !spawnHit; ring++) {
    const radius = ring * 4;
    const samples = ring === 0 ? [[0, 0]] : [];
    if (ring > 0) {
      for (let step = 0; step < 16; step++) {
        const angle = (step / 16) * Math.PI * 2;
        samples.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
      }
    }
    for (const [offsetX, offsetZ] of samples) {
      const x = THREE.MathUtils.clamp(centerX + offsetX, bounds.min.x + 0.5, bounds.max.x - 0.5);
      const z = THREE.MathUtils.clamp(centerZ + offsetZ, bounds.min.z + 0.5, bounds.max.z - 0.5);
      const hit = findTopSurface(x, z);
      if (hit) {
        spawnHit = hit;
        spawnX = x;
        spawnZ = z;
        break;
      }
    }
  }

  if (!spawn && !spawnHit) {
    scene.remove(visual);
    throw new Error('Could not find a walkable floor in this map.');
  }

  // Start safely above the detected surface so the normal gravity/landing code
  // settles the player onto the top of the map instead of placing the feet
  // directly into a thin or double-sided floor mesh.
  const spawnY = spawn ? spawn.position.y + 0.5 : spawnHit.point.y + 2.0;
  if (spawn) { spawnX = spawn.position.x; spawnZ = spawn.position.z; }
  const spawnYaw = spawn?.yaw || 0;

  const cast = createRayGrid(collisionMeshes);
  function groundHeight(x, y, z, stepUp = 0.6) {
    origin.set(x, y + stepUp, z);
    ray.set(origin, down);
    const hit = cast(ray.ray, Math.max(4000, (bounds.max.y - bounds.min.y) * 3 + 200))
      .find((h) => h.normal.y > 0.55);
    return hit ? hit.point.y : null;
  }

  function slide(position, dx, dz) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return [dx, dz];
    direction.set(dx / len, 0, dz / len);

    for (const height of RAY_HEIGHTS) {
      origin.set(position.x, position.y + height, position.z);
      ray.set(origin, direction);
      const hit = cast(ray.ray, len + RADIUS)[0];
      if (!hit) continue;
      normal.copy(hit.normal);
      if (normal.dot(direction) > 0) normal.negate();
      if (normal.y > 0.7) continue;
      normal.y = 0;
      if (normal.lengthSq() < 1e-6) continue;
      normal.normalize();
      const into = dx * normal.x + dz * normal.z;
      if (into < 0) {
        dx -= into * normal.x;
        dz -= into * normal.z;
      }
    }
    return [dx, dz];
  }

  return {
    id,
    visual,
    collisionMeshes,
    spawns: [{ classname: 'info_player_start', position: [spawnX, spawnY, spawnZ], yaw: spawnYaw }],
    spawn: {
      classname: 'info_player_start',
      position: new THREE.Vector3(spawnX, spawnY, spawnZ),
      yaw: spawnYaw
    },
    groundHeight,
    slide
  };
}

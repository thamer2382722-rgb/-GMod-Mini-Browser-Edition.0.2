
// map-loader.js
// Loads the converted gm_flatgrass_ramped map.
// Visual surfaces render from both sides.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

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

  const ray = new THREE.Raycaster();

  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const wallNormal = new THREE.Vector3();

  // Find the floor below the player.

  function groundHeight(x, y, z, stepUp = 0.6) {
    origin.set(x, y + stepUp, z);

    ray.set(origin, down);
    ray.near = 0;
    ray.far = 2000;

    const hits = ray.intersectObjects(collisionMeshes, false);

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
      ray.near = 0;
      ray.far = len + RADIUS;

      const hit = ray.intersectObjects(
        collisionMeshes,
        false
      )[0];

      if (!hit || !hit.face) continue;

      wallNormal.copy(hit.face.normal);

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
// Its visible meshes are also used for raycast movement collision.
export async function loadConstructMap(
  scene,
  { base = './public/maps/', renderer = null } = {}
) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(base + 'gm_construct.glb');
  const visual = gltf.scene;
  const aniso = renderer
    ? Math.min(4, renderer.capabilities.getMaxAnisotropy())
    : 1;
  const collisionMeshes = [];

  visual.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    collisionMeshes.push(object);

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
    throw new Error('gm_construct.glb contains no mesh geometry.');
  }

  scene.add(visual);
  visual.updateMatrixWorld(true);

  const bounds = new THREE.Box3().setFromObject(visual);
  if (bounds.isEmpty()) {
    scene.remove(visual);
    throw new Error('Could not calculate gm_construct map bounds.');
  }

  // The converted Construct map uses its map origin as the initial spawn
  // area. Start just above the map's lowest floor level.
  const spawnX = THREE.MathUtils.clamp(0, bounds.min.x + 1, bounds.max.x - 1);
  const spawnZ = THREE.MathUtils.clamp(0, bounds.min.z + 1, bounds.max.z - 1);
  const spawnY = bounds.min.y + 0.15;

  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const RAY_HEIGHTS = [0.35, 1.0, 1.6];
  const RADIUS = 0.35;

  function groundHeight(x, y, z, stepUp = 0.6) {
    origin.set(x, y + stepUp, z);
    ray.set(origin, down);
    ray.near = 0;
    ray.far = Math.max(2000, bounds.max.y - bounds.min.y + 100);
    const hits = ray.intersectObjects(collisionMeshes, false);
    return hits.length ? hits[0].point.y : null;
  }

  function slide(position, dx, dz) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return [dx, dz];
    direction.set(dx / len, 0, dz / len);

    for (const height of RAY_HEIGHTS) {
      origin.set(position.x, position.y + height, position.z);
      ray.set(origin, direction);
      ray.near = 0;
      ray.far = len + RADIUS;
      const hit = ray.intersectObjects(collisionMeshes, false)[0];
      if (!hit || !hit.face) continue;
      normal.copy(hit.face.normal);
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
    id: 'construct',
    visual,
    collisionMeshes,
    spawns: [{ classname: 'info_player_start', position: [spawnX, spawnY, spawnZ], yaw: 0 }],
    spawn: {
      classname: 'info_player_start',
      position: new THREE.Vector3(spawnX, spawnY, spawnZ),
      yaw: 0
    },
    groundHeight,
    slide
  };
}

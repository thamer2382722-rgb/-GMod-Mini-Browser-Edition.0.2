// map-loader.js - loads the converted gm_flatgrass_ramped map (visual + collision + spawns).
// New file: it does not change anything until main.js imports it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export async function loadFlatgrassMap(scene, { base = './public/maps/', renderer = null } = {}) {
  const loader = new GLTFLoader();

  const [visual, collision, info] = await Promise.all([
    loader.loadAsync(base + 'flatgrass_visual.glb'),
    loader.loadAsync(base + 'flatgrass_collision.glb'),
    fetch(base + 'flatgrass_spawns.json').then((r) => {
      if (!r.ok) throw new Error('Could not load flatgrass_spawns.json');
      return r.json();
    })
  ]);

  // ---- visual mesh ----
  const aniso = renderer ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 1;

  visual.scene.traverse((o) => {
    if (!o.isMesh) return;
    const materials = Array.isArray(o.material)
  ? o.material
  : [o.material];

for (const material of materials) {
  if (!material) continue;
  material.side = THREE.DoubleSide;
  material.needsUpdate = true;
}
    o.receiveShadow = true;
    o.castShadow = !/flatgrass$/i.test(o.material?.name || ''); // grass floor needs no shadow casting
    if (o.material?.map) o.material.map.anisotropy = aniso;
  });

  scene.add(visual.scene);

  // ---- collision mesh (never added to the scene, so it is invisible) ----
  const collisionMeshes = [];

  collision.scene.traverse((o) => {
    if (o.isMesh) {
      o.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      collisionMeshes.push(o);
    }
  });

  collision.scene.updateMatrixWorld(true);

  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const wallNormal = new THREE.Vector3();

  // Height of the floor under (x, z), looking down from a little above the feet.
  // Returns null when there is no floor.
  function groundHeight(x, y, z, stepUp = 0.6) {
    origin.set(x, y + stepUp, z);
    ray.set(origin, down);
    ray.near = 0;
    ray.far = 2000;
    const hits = ray.intersectObjects(collisionMeshes, false);
    return hits.length ? hits[0].point.y : null;
  }

  // Stops the player walking through walls. Returns the adjusted [dx, dz].
  const RAY_HEIGHTS = [0.35, 1.0, 1.6];
  const RADIUS = 0.35;

  function slide(position, dx, dz) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return [dx, dz];

    dir.set(dx / len, 0, dz / len);

    for (const h of RAY_HEIGHTS) {
      origin.set(position.x, position.y + h, position.z);
      ray.set(origin, dir);
      ray.near = 0;
      ray.far = len + RADIUS;

      const hit = ray.intersectObjects(collisionMeshes, false)[0];
      if (!hit || !hit.face) continue;

      wallNormal.copy(hit.face.normal);
      if (wallNormal.dot(dir) > 0) wallNormal.negate();   // face the player
      if (wallNormal.y > 0.7) continue;                    // walkable ramp/floor, not a wall

      wallNormal.y = 0;
      if (wallNormal.lengthSq() < 1e-6) continue;
      wallNormal.normalize();

      const into = dx * wallNormal.x + dz * wallNormal.z;
      if (into < 0) {
        dx -= into * wallNormal.x;
        dz -= into * wallNormal.z;
      }
    }

    return [dx, dz];
  }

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

// character-loader.js: puts a loaded GLB character into the game, and places the camera for first/third person.
// Used by src/main.js. The GLB itself is fetched by createCharacter().load() in src/character.js.
import * as THREE from 'three';

/**
 * Fit a loaded GLB to the player and swap it in for the placeholder.
 *
 * Measures the model's real bounding box, scales it uniformly to `targetHeight`, centres it on X/Z, puts its
 * lowest point exactly on y = 0 (the player's feet) and turns it by `yawOffset` so it faces the game's forward (-Z).
 * Works for any unit system (the bundled model is about 70 units tall, Z-up, facing +X).
 *
 * Nothing is touched until the model has been measured successfully, so on a bad model this throws and the
 * placeholder stays in place.
 *
 * @param {THREE.Object3D}   mount         Parent with its origin at the player's feet (character.mount).
 * @param {THREE.Object3D}   gltfScene     gltf.scene from GLTFLoader.
 * @param {THREE.Object3D[]} placeholders  Placeholder objects (capsule etc.) to remove and free.
 * @param {number}           targetHeight  Wanted height in world units (the physics capsule is 1.8).
 * @param {number}           yawOffset     Extra Y rotation so the model faces -Z.
 */
export function integrateCharacter(mount, gltfScene, placeholders = [], targetHeight = 1.8, yawOffset = 0) {
  gltfScene.removeFromParent();                       // measure detached, so no parent transform leaks into the numbers
  gltfScene.updateMatrixWorld(true);

  // 1. Real size -> uniform scale.
  const box = new THREE.Box3().setFromObject(gltfScene);
  const size = box.getSize(new THREE.Vector3());
  if (box.isEmpty() || !Number.isFinite(size.y) || size.y < 1e-6) {
    throw new Error('the GLB has no visible geometry to measure (empty bounding box)');
  }
  const scale = targetHeight / size.y;
  gltfScene.scale.multiplyScalar(scale);
  gltfScene.updateMatrixWorld(true);

  // 2. Re-measure after scaling: centre on X/Z, lowest point on y = 0 (feet on the ground).
  box.setFromObject(gltfScene);
  const centre = box.getCenter(new THREE.Vector3());
  gltfScene.position.x -= centre.x;
  gltfScene.position.y -= box.min.y;
  gltfScene.position.z -= centre.z;

  // 3. Facing. The holder turns the model about the feet-centred origin, so feet and centring are unaffected.
  const holder = new THREE.Group();
  holder.name = 'characterModel';
  holder.rotation.y = yawOffset;
  holder.add(gltfScene);

  // 4. Only now (the model is valid) remove the placeholder completely and free its GPU memory.
  for (const obj of placeholders) {
    obj.removeFromParent();
    obj.traverse(o => {
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) m.dispose();
    });
  }

  mount.add(holder);
  return { holder, scale, originalSize: size };
}

const _fwd = new THREE.Vector3();

/**
 * Position and aim the camera for first or third person, and show/hide the character body to match.
 * First person: eye height, body hidden. Third person: pulled back along the view direction, body visible.
 * Yaw and pitch come straight from the player's look input, so mouse and touch look are unchanged.
 *
 * @param {THREE.PerspectiveCamera} camera   (rotation.order must be 'YXZ', as set in main.js)
 * @param {{mode:'first'|'third', feet:THREE.Vector3, yaw:number, pitch:number,
 *          eyeHeight?:number, distance?:number, body?:THREE.Object3D}} s
 */
export function updateCameraMode(camera, { mode, feet, yaw, pitch, eyeHeight = 1.65, distance = 3.2, body = null }) {
  const third = mode === 'third';
  if (body) body.visible = third;

  camera.rotation.set(pitch, yaw, 0);
  camera.position.set(feet.x, feet.y + eyeHeight, feet.z);
  if (third) {
    camera.getWorldDirection(_fwd);
    camera.position.addScaledVector(_fwd, -distance);
    camera.position.y = Math.max(camera.position.y + 0.25, 0.2);   // never dip under the floor
  }
  camera.updateMatrixWorld();
  }
    

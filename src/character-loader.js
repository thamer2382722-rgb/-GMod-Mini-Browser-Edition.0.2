import * as THREE from 'three';

const DEFAULT_HEIGHT = 1.8;

// Frames (counted from entering third-person) at which the
// character's real height is re-measured. Re-measuring lets the
// skeleton settle into its animated pose before we trust the number.
const REMEASURE_FRAMES = [0, 30, 120];

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _target = new THREE.Vector3();
const _direction = new THREE.Vector3();

let measuredBody = null;
let measuredHeight = DEFAULT_HEIGHT;
let framesSinceMeasureStart = 0;
let wasThird = false;

/**
 * Fits the GLB character to the player's height
 * and places its feet at the player's origin.
 */
export function integrateCharacter(
  mount,
  gltfScene,
  placeholders = [],
  targetHeight = 1.8,
  yawOffset = 0
) {
  gltfScene.removeFromParent();
  gltfScene.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(gltfScene);
  const originalSize = box.getSize(new THREE.Vector3());

  if (
    box.isEmpty() ||
    !Number.isFinite(originalSize.y) ||
    originalSize.y < 0.000001
  ) {
    throw new Error(
      'Character model has no measurable Y-up geometry.'
    );
  }

  const scale = targetHeight / originalSize.y;

  gltfScene.scale.multiplyScalar(scale);
  gltfScene.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(gltfScene);
  const centre = scaledBox.getCenter(new THREE.Vector3());

  gltfScene.position.x -= centre.x;
  gltfScene.position.y -= scaledBox.min.y;
  gltfScene.position.z -= centre.z;

  const holder = new THREE.Group();
  holder.name = 'characterModel';

  // Character facing direction: -180 degrees.
  holder.rotation.y = yawOffset - Math.PI;

  holder.add(gltfScene);

  for (const obj of placeholders) {
    obj.removeFromParent();

    obj.traverse(child => {
      if (child.geometry) {
        child.geometry.dispose();
      }

      const materials = Array.isArray(child.material)
        ? child.material
        : child.material
          ? [child.material]
          : [];

      for (const material of materials) {
        material.dispose();
      }
    });
  }

  mount.add(holder);

  return {
    holder,
    scale,
    originalSize
  };
}

/**
 * Measures the character's real, currently rendered height
 * (skinning included). Returns null if it can't be measured.
 */
function measureBodyHeight(body) {
  body.updateWorldMatrix(true, true);

  _box.setFromObject(body, true);

  if (_box.isEmpty()) return null;

  _box.getSize(_size);

  if (!Number.isFinite(_size.y) || _size.y <= 0.000001) {
    return null;
  }

  return _size.y;
}

export function updateCameraMode(
  camera,
  {
    mode = 'first',
    feet,
    yaw,
    pitch,
    eyeHeight = 1.65,
    distance = 3.2,
    body = null
  }
) {
  const third = mode === 'third';

  if (body) {
    body.visible = third;
  }

  if (third) {
    // Start measuring again whenever the body changes
    // or we have just switched into third-person.
    if (body !== measuredBody || !wasThird) {
      measuredBody = body;
      measuredHeight = DEFAULT_HEIGHT;
      framesSinceMeasureStart = 0;
    }

    if (body && REMEASURE_FRAMES.includes(framesSinceMeasureStart)) {
      const height = measureBodyHeight(body);

      if (height) {
        measuredHeight = height;
      }
    }

    framesSinceMeasureStart++;

    // Back up far enough that the whole character fits on screen,
    // but never closer than the requested distance.
    const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
    const fitDistance = (measuredHeight * 0.65) / Math.tan(halfFov);
    const cameraDistance = Math.max(distance, fitDistance);

    // Aim at the middle of the body so head and feet both fit.
    _target.set(
      feet.x,
      feet.y + measuredHeight * 0.6,
      feet.z
    );

    _direction
      .set(
        -Math.sin(yaw) * Math.cos(pitch),
        Math.sin(pitch),
        -Math.cos(yaw) * Math.cos(pitch)
      )
      .normalize();

    camera.position.copy(_target);
    camera.position.addScaledVector(_direction, -cameraDistance);
    camera.position.y = Math.max(camera.position.y, 0.25);
    camera.lookAt(_target);
  } else {
    _target.set(feet.x, feet.y + eyeHeight, feet.z);

    camera.position.copy(_target);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw, 0);
  }

  wasThird = third;

  camera.updateMatrixWorld(true);
}

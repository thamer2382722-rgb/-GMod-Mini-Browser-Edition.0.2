
import * as THREE from 'three';

/**
 * Fits a GLB character to the player's height and places its feet
 * at the player's origin.
 *
 * Assumes the model uses Y-up coordinates.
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
    throw new Error('Character model has no measurable Y-up geometry.');
  }

  // Scale the model to the requested height.
  const scale = targetHeight / originalSize.y;
  gltfScene.scale.multiplyScalar(scale);
  gltfScene.updateMatrixWorld(true);

  // Centre the model and put its feet at ground level.
  box.setFromObject(gltfScene);

  const centre = box.getCenter(new THREE.Vector3());

  gltfScene.position.x -= centre.x;
  gltfScene.position.y -= box.min.y;
  gltfScene.position.z -= centre.z;

  // Create a holder for character rotation.
  const holder = new THREE.Group();
  holder.name = 'characterModel';
  holder.rotation.y = yawOffset;
  holder.add(gltfScene);

  // Remove placeholder objects safely.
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
 * Updates the first-person or third-person camera.
 */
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

  // Hide the body in first person.
  if (body) {
    body.visible = third;
  }

  const target = new THREE.Vector3(
    feet.x,
    feet.y + eyeHeight,
    feet.z
  );

  if (third) {
    // Calculate the direction the player is looking.
    const direction = new THREE.Vector3(
      -Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch)
    ).normalize();

    // Move the camera behind the player.
    camera.position.copy(target);
    camera.position.addScaledVector(direction, -distance);

    // Prevent the camera from going below the ground.
    camera.position.y = Math.max(camera.position.y, 0.25);

    // Aim the camera at the character.
    camera.lookAt(target);
  } else {
    // First-person camera.
    camera.position.copy(target);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw, 0);
  }

  camera.updateMatrixWorld(true);
}

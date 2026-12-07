
import * as THREE from 'three';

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

  // Rotate the character to correct its facing direction.
  holder.rotation.y = yawOffset + Math.PI;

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

  const target = new THREE.Vector3(
    feet.x,
    feet.y + eyeHeight,
    feet.z
  );

  if (third) {
    const direction = new THREE.Vector3(
      -Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch)
    ).normalize();

    camera.position.copy(target);
    camera.position.addScaledVector(direction, -distance);
    camera.position.y = Math.max(camera.position.y, 0.25);
    camera.lookAt(target);
  } else {
    camera.position.copy(target);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw, 0);
  }

  camera.updateMatrixWorld(true);
       }
      

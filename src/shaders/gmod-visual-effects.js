// Lightweight Source-inspired visual effects for the Three.js browser port.
// This recreates selected looks; compiled Source .vcs files are not loaded.
const waterUniforms = new Set();

function isWaterMesh(mesh) {
  const meshName = String(mesh.name || '').toLowerCase();
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const materialName = materials.map(m => String(m?.name || '').toLowerCase()).join(' ');
  return /water|liquid|reflect/.test(meshName + ' ' + materialName);
}

function addWaterShader(material) {
  if (!material || material.userData?.gmodWaterShader) return false;
  material.userData = material.userData || {};
  material.userData.gmodWaterShader = true;
  const uniforms = { uGModWaterTime: { value: 0 } };
  waterUniforms.add(uniforms);

  const previousCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (previousCompile) previousCompile.call(material, shader, renderer);
    shader.uniforms.uGModWaterTime = uniforms.uGModWaterTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGModWaterWorldPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGModWaterWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGModWaterTime;\nvarying vec3 vGModWaterWorldPos;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float gmodWaveA = sin(vGModWaterWorldPos.x * 0.075 + uGModWaterTime * 1.15);
        float gmodWaveB = cos(vGModWaterWorldPos.z * 0.09 - uGModWaterTime * 0.82);
        float gmodRipple = (gmodWaveA + gmodWaveB) * 0.5;
        float gmodFresnel = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
        diffuseColor.rgb *= 0.94 + gmodRipple * 0.025;
        diffuseColor.rgb += vec3(0.025, 0.075, 0.095) * (0.18 + gmodFresnel * 0.42);
      `);
  };
  material.customProgramCacheKey = () => 'gmod-water-ripple-v1';
  material.needsUpdate = true;
  return true;
}

export function applyGModVisualEffects(root) {
  if (!root) return { update() {} };
  let waterCount = 0;
  root.traverse(object => {
    if (!object.isMesh || !isWaterMesh(object)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (addWaterShader(material)) waterCount++;
    }
  });

  // A restrained emissive lift gives existing glowing props a bloom-like
  // appearance without an expensive full-screen post-processing pass.
  root.traverse(object => {
    if (!object.isMesh) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material?.emissive || material.emissive.getHex() === 0) continue;
      material.emissiveIntensity = Math.max(
        material.emissiveIntensity || 1,
        1.15
      );
    }
  });

  if (waterCount) {
    console.info('GMod-style water shader applied to', waterCount, 'material(s).');
  } else {
    console.info('No named water material found; water shader is ready when a water mesh is present.');
  }

  return {
    update(timeSeconds) {
      for (const uniforms of waterUniforms) {
        uniforms.uGModWaterTime.value = timeSeconds;
      }
    }
  };
}

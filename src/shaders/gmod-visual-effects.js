// Source-inspired shading for the Three.js browser port: sky, reflections, water,
// half-Lambert models and sun shadows. Compiled Source .vcs files are not loaded.
import * as THREE from 'three';

const SUN = new THREE.Vector3(-25, 45, 20); // sun offset from the player
const time = { value: 0 };

// Models: Source's half-Lambert wrap. Only skinned meshes are changed.
// No rim light: Male 07 has many inward normals, which a rim term turns white.
THREE.MeshStandardMaterial.prototype.onBeforeCompile = function (shader) {
  if (!shader.skinning) return;
  const chunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
    'float gmodWrap = dot( geometryNormal, directLight.direction ) * 0.5 + 0.5;\n' +
    'reflectedLight.directDiffuse += gmodWrap * gmodWrap * directLight.color * BRDF_Lambert( material.diffuseColor );');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <lights_physical_pars_fragment>', chunk);
};

/** The sky dome, and the environment map reflections are taken from. */
export function createSky(renderer, scene) {
  const uniforms = {
    uTime: time,
    uHorizon: { value: scene.fog.color }, // shared, so the sky always meets the fog
    uMid: { value: new THREE.Color(0x6fb1d6) },
    uZenith: { value: new THREE.Color(0x17447f) },
    uSun: { value: SUN.clone().normalize() },
    uGround: { value: 0 }
  };
  const material = new THREE.ShaderMaterial({
    uniforms, side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uTime, uGround; uniform vec3 uHorizon, uMid, uZenith, uSun; varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
      float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y); }
      void main() {
        vec3 d = normalize(vDir);
        vec3 color = mix(uHorizon, uMid, smoothstep(0.0, 0.16, d.y));
        color = mix(color, uZenith, smoothstep(0.1, 0.8, d.y));
        float sun = max(dot(d, uSun), 0.0);
        color += vec3(1.0, 0.78, 0.5) * (pow(sun, 12.0) * 0.18 + pow(sun, 1200.0) * 2.0);
        vec2 p = d.xz / (max(d.y, 0.0) + 0.12) * vec2(0.9, 2.2) + uTime * 0.01;
        float cloud = noise(p) * 0.55 + noise(p * 2.3) * 0.3 + noise(p * 5.1) * 0.15;
        color = mix(color, vec3(0.9, 0.93, 0.95), smoothstep(0.55, 0.85, cloud) * smoothstep(0.02, 0.25, d.y) * 0.3);
        if (uGround > 0.5 && d.y < 0.0) color = vec3(0.09, 0.11, 0.07);
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(950, 32, 20), material);
  sky.renderOrder = -1000;
  scene.add(sky);

  // shortcut: one reflection map for every map and position; add probes if interiors need them.
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const capture = new THREE.Scene();
    const dome = material.clone();
    dome.uniforms.uGround.value = 1;
    capture.add(new THREE.Mesh(sky.geometry, dome));
    scene.environment = pmrem.fromScene(capture, 0, 1, 2000).texture;
    dome.dispose();
    pmrem.dispose();
  } catch (error) {
    console.warn('Environment reflections are not supported on this device:', error);
  }
  return sky;
}

/** Sharper shadows on capable devices; call once. */
export function setupSunShadow(renderer, sun) {
  const weak = matchMedia('(pointer: coarse)').matches || renderer.capabilities.maxTextureSize < 4096 || (navigator.deviceMemory || 8) < 4;
  sun.shadow.mapSize.setScalar(weak ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40 });
  sun.shadow.camera.updateProjectionMatrix();
}

const right = new THREE.Vector3(0, 1, 0).cross(SUN).normalize();
const up = SUN.clone().cross(right).normalize();
/** Follows the target in whole shadow-map texels, so edges do not shimmer while walking. */
export function updateShaders(seconds, sun, target) {
  time.value = seconds;
  const texel = 80 / sun.shadow.mapSize.x;
  sun.target.position.copy(target);
  for (const axis of [right, up]) {
    const along = target.dot(axis);
    sun.target.position.addScaledVector(axis, Math.round(along / texel) * texel - along);
  }
  sun.position.copy(sun.target.position).add(SUN);
  sun.target.updateMatrixWorld();
}

function water(material) {
  Object.assign(material, { roughness: 0.08, metalness: 0.35, transparent: true, emissiveIntensity: 0.1 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWaterPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vWaterPos;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 p = vWaterPos.xz, slope = vec2(0.0);
          slope += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 0.7 + uTime * 1.1) * 0.05;
          slope += vec2(-0.5, 0.86) * cos(dot(p, vec2(-0.5, 0.86)) * 1.6 + uTime * 1.7) * 0.04;
          slope += vec2(0.97, -0.22) * cos(dot(p, vec2(0.97, -0.22)) * 3.4 + uTime * 2.6) * 0.025;
          slope /= 1.0 + length(vViewPosition) * 0.03; // far ripples would only alias
          normal = normalize((viewMatrix * vec4(-slope.x, 1.0, -slope.y, 0.0)).xyz);
          if (!gl_FrontFacing) normal = -normal;
        }`)
      // Fresnel: clear looking straight down, mirror-like at grazing angles.
      .replace('#include <opaque_fragment>', `diffuseColor.a *= mix(0.72, 1.0, pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0));
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'gmod-water';
}

/** Upgrades a loaded map's water and glass materials. */
export function applyGModVisualEffects(root) {
  root?.traverse((object) => {
    if (!object.isMesh) return;
    for (const material of [object.material].flat()) {
      if (!material?.isMeshStandardMaterial || material.userData.gmod) continue;
      material.userData.gmod = true;
      const name = (object.name + ' ' + material.name).toLowerCase();
      if (/water/.test(name) && !/beneath/.test(name)) water(material);
      else if (/glass/.test(name)) Object.assign(material, { roughness: 0.15 }); // reflective only: these panels have nothing behind them
      material.needsUpdate = true;
    }
  });
}

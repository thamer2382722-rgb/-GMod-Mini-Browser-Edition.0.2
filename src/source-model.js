// A complete model from an addon: meshes, VMT/VTF materials, body groups and sequences.
import * as THREE from 'three';
import { loadSourceModelFromAddon } from './source-addon-loader.js';
import { buildClips } from './source-mdl-anim.js';
import { decodeVTF } from './vtf.js';

const clean = (path) => String(path || '').replace(/\\/g, '/').toLowerCase();

async function bufferOf(file) {
  const data = file.data ?? file.blob;
  if (data instanceof Blob) return data.arrayBuffer();
  return data instanceof ArrayBuffer ? data : data.slice().buffer;
}

export function addonFiles(addon) {
  if (!addon.fileMap) addon.fileMap = new Map((addon.files || []).map((file) => [clean(file.path), file]));
  return addon.fileMap;
}

const materialCache = new WeakMap();
/** name is relative to materials/, without extension. Returns null when the addon lacks it. */
export async function loadAddonMaterial(addon, name) {
  if (!materialCache.has(addon)) materialCache.set(addon, new Map());
  const cache = materialCache.get(addon), key = clean(name);
  if (!cache.has(key)) cache.set(key, (async () => {
    const vmt = addonFiles(addon).get('materials/' + key + '.vmt');
    if (!vmt) return null;
    const source = new TextDecoder().decode(await bufferOf(vmt)).replace(/\/\/.*$/gm, '');
    const value = (param) => source.match(new RegExp('"?\\$' + param + '"?\\s+"?([^"\\r\\n]+)', 'i'))?.[1].trim();
    const on = (param) => value(param) === '1';
    const load = async (name, colorSpace) => {
      const vtf = name && addonFiles(addon).get('materials/' + clean(name).replace(/\.vtf$/, '') + '.vtf');
      if (!vtf) return null;
      // A format the decoder lacks must cost only this texture, not the whole model or map.
      let image;
      try { image = decodeVTF(await bufferOf(vtf)); }
      catch (error) { console.warn('Addon texture skipped:', name, error.message); return null; }
      const texture = new THREE.DataTexture(image.data, image.width, image.height);
      texture.colorSpace = colorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.needsUpdate = true;
      return texture;
    };
    // Phong exponent -> roughness; $envmap makes the surface noticeably reflective.
    const reflective = !!value('envmap');
    const shine = on('phong') ? Math.min(1, Math.max(0.2, Math.sqrt(2 / ((parseFloat(value('phongexponent')) || 20) + 2)))) : 0.85;
    const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide,
      roughness: reflective ? Math.min(shine, 0.3) : shine, metalness: reflective ? 0.35 : 0 });
    material.map = await load(value('basetexture'), THREE.SRGBColorSpace);
    // shortcut: $ssbump maps are skipped; they need Source's three-basis lighting.
    if (!on('ssbump')) material.normalMap = await load(value('bumpmap') || value('normalmap'), THREE.NoColorSpace);
    if (material.normalMap) material.normalScale.set(1, -1); // Source uses DirectX-style green
    const tint = (value('color2') || value('color') || '').match(/[\d.]+/g);
    if (tint?.length >= 3) material.color.setRGB(...tint.slice(0, 3).map((n) => Math.min(1, n > 1 ? n / 255 : +n)), THREE.SRGBColorSpace);
    if (on('selfillum')) {
      material.emissive.set(0xffffff);
      material.emissiveMap = material.map;
      // The base texture's alpha says which pixels glow.
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= diffuseColor.a;');
      };
      material.customProgramCacheKey = () => 'gmod-selfillum';
    }
    const alpha = parseFloat(value('alpha'));
    if (alpha < 1) { material.opacity = alpha; material.transparent = true; }
    if (on('additive')) { material.blending = THREE.AdditiveBlending; material.transparent = true; material.depthWrite = false; }
    else if (on('translucent')) material.transparent = true;
    if (on('alphatest')) material.alphaTest = parseFloat(value('alphatestreference')) || 0.5;
    return material;
  })().catch((error) => { console.warn('Addon material ' + key + ':', error); return null; }));
  return cache.get(key);
}

/**
 * Loads models/....mdl from an addon in Source units (Z up, +X forward).
 * Returns null when the addon does not contain it.
 */
export async function loadAddonModel(addon, path) {
  const mdlFile = addonFiles(addon).get(clean(path));
  if (!mdlFile) return null;
  const result = await loadSourceModelFromAddon(addon, mdlFile.path);
  const { group, mdl } = result.group ? result : { group: result };
  if (!mdl) throw new Error('Model loader returned no model data.');

  const materials = await Promise.all(mdl.textures.map(async (texture) => {
    for (const folder of mdl.textureDirectories) {
      const material = await loadAddonMaterial(addon, clean(folder + texture));
      if (material) return material;
    }
    return new THREE.MeshStandardMaterial({ color: 0x9aa4ad, roughness: 0.8, side: THREE.DoubleSide });
  }));
  let bones = null;
  const parts = [];
  group.traverse((object) => {
    if (!object.isSkinnedMesh) return;
    bones ||= object.skeleton.bones;
    object.material = materials[mdl.skinsTable[0][object.userData.materialIndex]] || object.material;
    object.frustumCulled = false;
    parts.push(object);
  });
  // Body groups: show one variant of each body part.
  const bodygroup = (part, variant) => parts.forEach((mesh) => {
    if (mesh.userData.bodyPart === part) mesh.visible = mesh.userData.variant === variant;
  });
  new Set(parts.map((mesh) => mesh.userData.bodyPart)).forEach((part) => bodygroup(part, 0));
  const clips = bones ? buildClips(await bufferOf(mdlFile), bones) : new Map();
  return { group, clips, bodygroup };
}

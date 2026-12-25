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
    const base = value('basetexture');
    const vtf = base && addonFiles(addon).get('materials/' + clean(base) + '.vtf');
    const additive = value('additive') === '1';
    const material = new THREE.MeshPhongMaterial({ side: THREE.DoubleSide, shininess: value('phong') === '1' ? 60 : 8 });
    if (vtf) {
      const image = decodeVTF(await bufferOf(vtf));
      const texture = new THREE.DataTexture(image.data, image.width, image.height);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.needsUpdate = true;
      material.map = texture;
    }
    if (additive) { material.blending = THREE.AdditiveBlending; material.transparent = true; material.depthWrite = false; }
    else if (value('translucent') === '1') material.transparent = true;
    if (value('alphatest') === '1') material.alphaTest = 0.5;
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
    return new THREE.MeshPhongMaterial({ color: 0x9aa4ad, side: THREE.DoubleSide });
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

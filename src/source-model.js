// A complete model from an addon: meshes, VMT/VTF materials, body groups and sequences.
import * as THREE from 'three';
import { loadSourceModelFromAddon } from './source-addon-loader.js';
import { buildClips } from './source-mdl-anim.js';
import { readMdlHeader } from './addon-assets.js';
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
/** $basetexturetransform, the TextureScroll proxy and multi-frame textures. */
function animate(material, source, value) {
  const map = material.map;
  if (!map) return;
  const transform = value('basetexturetransform')?.match(/center\s+(\S+)\s+(\S+)\s+scale\s+(\S+)\s+(\S+)\s+rotate\s+(\S+)\s+translate\s+(\S+)\s+(\S+)/i)?.slice(1).map(parseFloat);
  if (transform?.every(Number.isFinite)) {
    const [cx, cy, sx, sy, angle, tx, ty] = transform;
    map.center.set(cx, cy); map.repeat.set(sx, sy); map.offset.set(tx, ty); map.rotation = THREE.MathUtils.degToRad(angle);
  }
  const number = (name) => parseFloat(source.match(new RegExp('"?' + name + '"?\\s+"?([-\\d.]+)', 'i'))?.[1]);
  const rate = /texturescroll/i.test(source) ? number('texturescrollrate') : NaN;
  const angle = THREE.MathUtils.degToRad(number('texturescrollangle') || 0);
  const frames = map.userData.frames;
  const fps = number('animatedtextureframerate') || 15;
  if (!frames && !rate) return;
  let shown = 0;
  material.onBeforeRender = () => {
    const seconds = performance.now() / 1000;
    if (rate) map.offset.set(Math.cos(angle) * rate * seconds % 1, Math.sin(angle) * rate * seconds % 1);
    if (!frames) return;
    const frame = Math.floor(seconds * fps) % frames.count;
    if (frame === shown) return;
    shown = frame;
    map.image.data.set(decodeVTF(frames.buffer, { frame }).data);
    map.needsUpdate = true;
  };
}

/** name is relative to materials/, without extension. Returns null when the addon lacks it. */
export async function loadAddonMaterial(addon, name) {
  if (!materialCache.has(addon)) materialCache.set(addon, new Map());
  const cache = materialCache.get(addon), key = clean(name);
  if (!cache.has(key)) cache.set(key, (async () => {
    const vmt = addonFiles(addon).get('materials/' + key + '.vmt');
    if (!vmt) return null;
    const read = async (file) => new TextDecoder().decode(await bufferOf(file)).replace(/\/\/.*$/gm, '');
    let source = await read(vmt);
    // "patch" materials (common in maps) add to another one; the patch's own values come first.
    const include = source.match(/"?include"?\s+"([^"]+)"/i)?.[1];
    const base = include && addonFiles(addon).get(clean(include));
    if (base) source += '\n' + await read(base);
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
      if (image.frames > 1) texture.userData.frames = { buffer: await bufferOf(vtf), count: image.frames };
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
    animate(material, source, value);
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
  const clips = bones ? await animationsOf(addon, mdlFile, bones) : new Map();
  return { group, clips, bodygroup };
}

/** The model's own sequences plus those of its $includemodel files; .ani blocks included. */
async function animationsOf(addon, mdlFile, bones) {
  const clips = new Map(), seen = new Set();
  const visit = async (file, match) => {
    const path = clean(file.path);
    if (seen.has(path) || seen.size > 32) return;
    seen.add(path);
    try {
      const buffer = await bufferOf(file);
      const ani = addonFiles(addon).get(path.replace(/\.mdl$/, '.ani'));
      for (const [name, clip] of buildClips(buffer, bones, { match, ani: ani ? await bufferOf(ani) : null })) {
        if (!clips.has(name)) clips.set(name, clip);
      }
      for (const include of readMdlHeader(new Uint8Array(buffer)).includes) {
        const next = addonFiles(addon).get(include);
        if (next) await visit(next, true);
      }
    } catch (error) { console.warn('Animations skipped:', path, error.message); }
  };
  await visit(mdlFile, false);
  return clips;
}

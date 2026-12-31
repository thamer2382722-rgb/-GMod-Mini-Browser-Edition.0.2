// A BSP from one installed addon, as a playable map. Textures come from the same addon;
// the rest get the flat colour the map compiler stored for them.
import * as THREE from 'three';
import { parseBSP } from './bsp.js';
import { mapFromScene } from './map-loader.js?v=3';
import { addonFiles, loadAddonMaterial, loadAddonModel } from './source-model.js';
import { UNIT } from './addon-weapon-view.js?v=shaders-1';

export async function loadAddonMap(scene, addon, path, { renderer = null } = {}) {
  const file = addonFiles(addon).get(String(path).toLowerCase());
  if (!file) throw new Error('The map is missing from this addon.');
  const data = file.data instanceof Blob ? await file.data.arrayBuffer()
    : file.data instanceof ArrayBuffer ? file.data : file.data.slice().buffer;
  const bsp = parseBSP(data);
  // Files packed into the map override the addon's own for this map only.
  const content = bsp.files.length ? { ...addon, files: [...addon.files, ...bsp.files], fileMap: null } : addon;
  // Source is Z up in inches; the game is Y up.
  const toWorld = (x, y, z) => [x * UNIT, z * UNIT, -y * UNIT];
  const visual = new THREE.Group();
  let lightMap = null;
  if (bsp.lightmap) {
    lightMap = new THREE.DataTexture(bsp.lightmap.data, bsp.lightmap.width, bsp.lightmap.height);
    lightMap.colorSpace = THREE.SRGBColorSpace;
    lightMap.magFilter = lightMap.minFilter = THREE.LinearFilter;
    lightMap.channel = 1;
    lightMap.needsUpdate = true;
  }
  let flat = 0;
  for (const [name, group] of bsp.groups) {
    const positions = new Float32Array(group.positions.length), normals = new Float32Array(group.normals.length);
    for (let i = 0; i < positions.length; i += 3) {
      positions.set(toWorld(group.positions[i], group.positions[i + 1], group.positions[i + 2]), i);
      normals.set([group.normals[i], group.normals[i + 2], -group.normals[i + 1]], i);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(group.uvs, 2));
    let material = await loadAddonMaterial(content, name);
    const textured = !!material?.map;
    if (!textured) {
      flat++;
      material = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...group.color, THREE.SRGBColorSpace), roughness: 0.9 });
    }
    if (lightMap) {
      // The map's baked light replaces the game's lamps on the world itself.
      geometry.setAttribute('uv1', new THREE.Float32BufferAttribute(group.lightUvs, 2));
      const basic = new THREE.MeshBasicMaterial({ color: material.color, map: material.map, lightMap, lightMapIntensity: 2 * Math.PI,
        transparent: material.transparent, opacity: material.opacity, alphaTest: material.alphaTest });
      basic.onBeforeRender = material.onBeforeRender;
      material = basic;
    } else if (textured) material = material.clone();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    visual.add(mesh);
  }

  // Static props: one loaded model, shared by every place it stands.
  const templates = new Map(), missing = new Set();
  // shortcut: the first 600 props are placed as separate meshes; instance them if big maps lag.
  for (const prop of bsp.props.slice(0, 600)) {
    if (!templates.has(prop.model)) {
      const source = await loadAddonModel(content, prop.model).catch(() => null);
      const parts = [];
      source?.group.updateMatrixWorld(true);
      source?.group.traverse((o) => { if (o.isMesh && o.visible) parts.push(o); });
      if (!parts.length) missing.add(prop.model);
      templates.set(prop.model, parts);
    }
    const [pitch, yaw, roll] = prop.angles.map(THREE.MathUtils.degToRad);
    const place = new THREE.Matrix4().compose(new THREE.Vector3(...toWorld(...prop.pos)),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(roll, pitch, yaw, 'ZYX'))),
      new THREE.Vector3(UNIT, UNIT, UNIT));
    for (const part of templates.get(prop.model)) {
      // Static props never animate, so the bind pose is drawn as an ordinary mesh.
      const mesh = new THREE.Mesh(part.geometry, part.material);
      mesh.applyMatrix4(place.clone().multiply(part.matrixWorld));
      mesh.userData.noCollide = !prop.solid;
      visual.add(mesh);
    }
  }
  const start = bsp.entities.find((entity) => /^info_player_(start|deathmatch|terrorist|combine|rebel)$/.test(entity.classname) && entity.origin);
  const spawn = start && {
    position: new THREE.Vector3(...toWorld(...start.origin.split(' ').map(Number))),
    // Source yaw 0 faces +X; the game's yaw 0 faces -Z.
    yaw: THREE.MathUtils.degToRad(Number(start.angles?.split(' ')[1] || 0) - 90)
  };
  const map = mapFromScene(scene, visual, { renderer, spawn, id: 'addon:' + addon.id + ':' + path });
  map.flatMaterials = flat;
  map.notes = [...bsp.skipped, ...(missing.size ? [missing.size + ' prop model(s) are not in the addon'] : []),
    ...(bsp.props.length > 600 ? ['only 600 of ' + bsp.props.length + ' static props placed'] : [])];
  return map;
}

// A BSP from one installed addon, as a playable map. Textures come from the same addon;
// the rest get the flat colour the map compiler stored for them.
import * as THREE from 'three';
import { parseBSP } from './bsp.js';
import { mapFromScene } from './map-loader.js?v=3';
import { addonFiles, loadAddonMaterial } from './source-model.js';
import { UNIT } from './addon-weapon-view.js?v=shaders-1';

export async function loadAddonMap(scene, addon, path, { renderer = null } = {}) {
  const file = addonFiles(addon).get(String(path).toLowerCase());
  if (!file) throw new Error('The map is missing from this addon.');
  const data = file.data instanceof Blob ? await file.data.arrayBuffer()
    : file.data instanceof ArrayBuffer ? file.data : file.data.slice().buffer;
  const bsp = parseBSP(data);
  // Source is Z up in inches; the game is Y up.
  const toWorld = (x, y, z) => [x * UNIT, z * UNIT, -y * UNIT];
  const visual = new THREE.Group();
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
    let material = await loadAddonMaterial(addon, name);
    if (material?.map) material = material.clone();
    else {
      flat++;
      material = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...group.color, THREE.SRGBColorSpace), roughness: 0.9 });
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    visual.add(mesh);
  }
  const start = bsp.entities.find((entity) => /^info_player_(start|deathmatch|terrorist|combine|rebel)$/.test(entity.classname) && entity.origin);
  const spawn = start && {
    position: new THREE.Vector3(...toWorld(...start.origin.split(' ').map(Number))),
    // Source yaw 0 faces +X; the game's yaw 0 faces -Z.
    yaw: THREE.MathUtils.degToRad(Number(start.angles?.split(' ')[1] || 0) - 90)
  };
  const map = mapFromScene(scene, visual, { renderer, spawn, id: 'addon:' + addon.id + ':' + path });
  map.flatMaterials = flat;
  return map;
}

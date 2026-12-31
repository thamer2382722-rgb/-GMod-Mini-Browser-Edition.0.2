// Source .bsp geometry reader. A JavaScript port of the loadMap() mesher in
// VBSp.js (https://github.com/MDFL64/vbsp.js, MIT, Copyright (c) 2015 Adam Coggeshall),
// which draws to its own canvas; this returns plain arrays for Three.js instead, and adds UVs.
// Licence text: ./vendor/vbsp.LICENSE
import { lzmaDecodeFile } from './vendor/lzma-decode.js';

const LUMP = { lighting: 8, lightingHdr: 53, facesHdr: 58, gameLump: 35, pakfile: 40, entities: 0, planes: 1, texdata: 2, verts: 3, texinfo: 6, faces: 7, edges: 12, surfedges: 13, models: 14, dispinfo: 26, dispverts: 33, strings: 43, stringTable: 44 };
const SKIP_FLAGS = 0x2 | 0x4 | 0x40 | 0x80 | 0x200; // sky, sky2d, trigger, nodraw, skip

function entitiesOf(text) {
  return [...text.matchAll(/\{([^{}]*)\}/g)].map(([, body]) => Object.fromEntries(
    [...body.matchAll(/"([^"]*)"\s+"([^"]*)"/g)].map(([, key, value]) => [key, value])));
}

/** Valve's LZMA wrapper: "LZMA", size u32, packed size u32, 5 property bytes, data. */
function unpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 17 || view.getUint32(0, true) !== 0x414d5a4c) return bytes;
  const size = view.getUint32(4, true), packed = view.getUint32(8, true);
  if (size > 128 * 1024 * 1024 || 17 + packed > bytes.length) throw new Error('Damaged compressed map data.');
  const alone = new Uint8Array(13 + packed);
  alone.set(bytes.subarray(12, 17));
  new DataView(alone.buffer).setUint32(5, size, true);
  alone.set(bytes.subarray(17, 17 + packed), 13);
  return new Uint8Array(lzmaDecodeFile(alone, undefined, { maxSize: 128 * 1024 * 1024 }));
}

/** Files packed inside the map: a ZIP, normally stored uncompressed. */
function pakFiles(bytes, skipped) {
  const files = [];
  if (bytes.length < 22) return files;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return files;
  let at = view.getUint32(end + 16, true), total = 0;
  for (let i = view.getUint16(end + 10, true); i > 0 && at + 46 <= end; i--) {
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, '/').toLowerCase();
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!/^(materials|models)\//.test(path) || path.includes('..') || local + 30 > bytes.length) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packed > bytes.length || (total += size) > 200 * 1024 * 1024) break;
    if (method === 0) files.push({ path, data: bytes.slice(start, start + size) });
    else if (method === 14) {
      // ZIP's LZMA: 2 version bytes, 2 length bytes, 5 property bytes, data.
      const alone = new Uint8Array(13 + packed - 9);
      alone.set(bytes.subarray(start + 4, start + 9));
      new DataView(alone.buffer).setUint32(5, size, true);
      alone.set(bytes.subarray(start + 9, start + packed), 13);
      try { files.push({ path, data: new Uint8Array(lzmaDecodeFile(alone, undefined, { maxSize: 64 * 1024 * 1024 })) }); }
      catch { skipped.add('unreadable packed file ' + path); }
    } else skipped.add('packed file compression ' + method);
  }
  return files;
}

/** Static props from the "sprp" game lump: [{model, pos, angles, solid}] */
function staticProps(buffer, offset, length, skipped) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (length < 4) return [];
  const count = Math.min(view.getInt32(offset, true), 64);
  for (let i = 0; i < count; i++) {
    const at = offset + 4 + i * 16;
    if (view.getUint32(at, true) !== 0x73707270) continue;
    const flags = view.getUint16(at + 4, true), start = view.getUint32(at + 8, true), size = view.getUint32(at + 12, true);
    let data = bytes.subarray(start, start + size);
    if (flags & 1) data = unpack(bytes.subarray(start));
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let p = 0;
    const int = () => { const v = d.getInt32(p, true); p += 4; return v; };
    const names = Array.from({ length: Math.min(int(), 4096) }, () => {
      const raw = data.subarray(p, p += 128), nul = raw.indexOf(0);
      return new TextDecoder().decode(raw.subarray(0, nul < 0 ? 128 : nul)).replace(/\\/g, '/').toLowerCase();
    });
    const leaves = int();
    p += leaves * 2;
    const total = int();
    if (total <= 0) return [];
    // The record grew with each prop version; its size follows from what is left.
    const stride = Math.floor((data.length - p) / total);
    if (stride < 31 || total > 65536) { skipped.add('static props with an unknown layout'); return []; }
    return Array.from({ length: total }, (_, j) => {
      const at = p + j * stride, f = (o) => d.getFloat32(at + o, true);
      return { model: names[d.getUint16(at + 24, true)], pos: [f(0), f(4), f(8)], angles: [f(12), f(16), f(20)], solid: d.getUint8(at + 30) !== 0 };
    }).filter((prop) => prop.model);
  }
  return [];
}

/**
 * Returns { version, groups: Map(material -> {positions, normals, uvs, lightUvs, color}),
 * entities, props, files (packed in the map), lightmap, skipped }. Source units, Z up.
 */
export function parseBSP(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (buffer.byteLength < 1036 || view.getUint32(0, true) !== 0x50534256) throw new Error('Not a Source .bsp map.');
  const version = view.getInt32(4, true);
  if (version < 19 || version > 21) throw new Error('Unsupported BSP version ' + version + ' (19 to 21 are supported).');
  const skipped = new Set();
  // Each lump as its own little file, unpacked when the map stores it compressed.
  const lump = (id, size) => {
    const offset = view.getInt32(8 + id * 16, true), length = view.getInt32(12 + id * 16, true);
    if (offset < 0 || length < 0 || offset + length > buffer.byteLength) throw new Error('Damaged .bsp: lump ' + id + ' is outside the file.');
    const data = unpack(bytes.subarray(offset, offset + length));
    const count = Math.floor(data.length / size);
    return { offset, data, view: new DataView(data.buffer, data.byteOffset, data.byteLength), count, at: (i) => {
      if (!(i >= 0 && i < count)) throw new Error('Damaged .bsp: index out of range in lump ' + id + '.');
      return i * size;
    } };
  };
  const planes = lump(LUMP.planes, 20), texdata = lump(LUMP.texdata, 32), verts = lump(LUMP.verts, 12), texinfo = lump(LUMP.texinfo, 72);
  const faces = lump(LUMP.faces, 56), edges = lump(LUMP.edges, 4), surfedges = lump(LUMP.surfedges, 4), models = lump(LUMP.models, 48);
  const dispinfo = lump(LUMP.dispinfo, 176), dispverts = lump(LUMP.dispverts, 20), strings = lump(LUMP.strings, 1), table = lump(LUMP.stringTable, 4);
  const entityLump = lump(LUMP.entities, 1);
  const entities = entitiesOf(new TextDecoder().decode(entityLump.data));
  const vector = (from, at) => [from.view.getFloat32(at, true), from.view.getFloat32(at + 4, true), from.view.getFloat32(at + 8, true)];
  const int = (from, at) => from.view.getInt32(at, true);
  const short = (from, at) => from.view.getInt16(at, true);
  const ushort = (from, at) => from.view.getUint16(at, true);
  // HDR-only maps keep their lighting in the second pair of lumps.
  let lighting = lump(LUMP.lighting, 1), lightFaces = faces;
  if (!lighting.data.length) {
    lighting = lump(LUMP.lightingHdr, 1);
    const hdr = lump(LUMP.facesHdr, 56);
    if (hdr.count === faces.count) lightFaces = hdr;
  }
  const patches = [], lit = [];
  const vertex = (surfedge) => {
    const edge = int(surfedges, surfedges.at(surfedge));
    return vector(verts, verts.at(ushort(edges, edges.at(Math.abs(edge)) + (edge < 0 ? 2 : 0))));
  };

  // Brush entities (doors, func_brush...) are placed by their entity's origin; triggers stay hidden.
  const origins = new Map([[0, [0, 0, 0]]]);
  for (const entity of entities) {
    const index = /^\*\d+$/.test(entity.model) ? Number(entity.model.slice(1)) : -1;
    if (index > 0 && !/^trigger_/.test(entity.classname)) origins.set(index, (entity.origin || '0 0 0').split(' ').map(Number));
  }

  const groups = new Map();
  let triangles = 0;
  for (const [modelIndex, origin] of origins) {
    if (modelIndex >= models.count) continue;
    const model = models.at(modelIndex), first = int(models, model + 40), count = int(models, model + 44);
    for (let f = first; f < first + count; f++) {
      const face = faces.at(f);
      const info = texinfo.at(short(faces, face + 10));
      if (int(texinfo, info + 64) & SKIP_FLAGS) continue;
      const data = texdata.at(int(texinfo, info + 68));
      const nameStart = int(table, table.at(int(texdata, data + 12)));
      const nameEnd = strings.data.indexOf(0, nameStart);
      const name = new TextDecoder().decode(strings.data.subarray(nameStart, nameEnd)).replace(/\\/g, '/').toLowerCase();
      if (name.startsWith('tools/')) continue;
      let group = groups.get(name);
      if (!group) groups.set(name, group = { positions: [], normals: [], uvs: [], lightUvs: [], color: vector(texdata, data).map((n) => Math.sqrt(Math.max(0, Math.min(1, n)))) });
      const size = [int(texdata, data + 16) || 1, int(texdata, data + 20) || 1];
      const axis = (row) => [0, 1, 2, 3].map((k) => texinfo.view.getFloat32(info + row * 16 + k * 4, true));
      const axes = [axis(0), axis(1)];
      // This face's patch of the lightmap: offset of its samples and its size in luxels.
      const light = lightFaces.at(f);
      const lightAt = int(lightFaces, light + 20);
      const extent = [int(lightFaces, light + 36) + 1, int(lightFaces, light + 40) + 1];
      let patch = -1;
      if (lightAt >= 0 && extent[0] > 0 && extent[1] > 0 && extent[0] <= 128 && extent[1] <= 128
        && lightAt + extent[0] * extent[1] * 4 <= lighting.data.length) patch = patches.push({ at: lightAt, extent }) - 1;
      const mins = [int(lightFaces, light + 28), int(lightFaces, light + 32)];
      const lightAxes = [axis(2), axis(3)];
      const luxel = (p) => lightAxes.map((a, i) => p[0] * a[0] + p[1] * a[1] + p[2] * a[2] + a[3] - mins[i]);
      // UVs come from the flat point, before any displacement moves it.
      const uv = (p) => axes.map((a, i) => (p[0] * a[0] + p[1] * a[1] + p[2] * a[2] + a[3]) / size[i]);
      const triangle = (a, b, c, normal) => {
        if (++triangles > 1500000) throw new Error('This map has too many triangles for a browser.');
        // Source winds clockwise; Three.js and the floor test need the front face counter-clockwise.
        const u = a.pos.map((n, k) => b.pos[k] - n), v = a.pos.map((n, k) => c.pos[k] - n);
        const front = (u[1] * v[2] - u[2] * v[1]) * normal[0] + (u[2] * v[0] - u[0] * v[2]) * normal[1] + (u[0] * v[1] - u[1] * v[0]) * normal[2];
        for (const corner of front < 0 ? [a, c, b] : [a, b, c]) {
          group.positions.push(corner.pos[0] + origin[0], corner.pos[1] + origin[1], corner.pos[2] + origin[2]);
          group.normals.push(...normal);
          group.uvs.push(...corner.uv);
          lit.push(group.lightUvs, group.lightUvs.length, patch);
          group.lightUvs.push(...(corner.light || [0, 0]));
        }
      };
      const numEdges = short(faces, face + 8), firstEdge = int(faces, face + 4);
      const points = Array.from({ length: Math.max(0, numEdges) }, (_, i) => vertex(firstEdge + i));
      const side = faces.data[face + 2] ? -1 : 1;
      const planeNormal = vector(planes, planes.at(ushort(faces, face))).map((n) => n * side);
      const displacement = short(faces, face + 12);
      if (displacement < 0) {
        const corners = points.map((pos) => ({ pos, uv: uv(pos), light: luxel(pos) }));
        for (let i = 2; i < corners.length; i++) triangle(corners[0], corners[i - 1], corners[i], planeNormal);
        continue;
      }
      if (points.length !== 4) continue;
      const disp = dispinfo.at(displacement), start = vector(dispinfo, disp);
      const power = int(dispinfo, disp + 20), vertStart = int(dispinfo, disp + 12);
      if (power < 2 || power > 4) throw new Error('Damaged .bsp: bad displacement power.');
      const distance = (p) => Math.abs(p[0] - start[0]) + Math.abs(p[1] - start[1]) + Math.abs(p[2] - start[2]);
      const base = points.reduce((best, p, i) => (distance(p) < distance(points[best]) ? i : best), 0);
      const [p0, p1, p2, p3] = [0, 1, 2, 3].map((i) => points[(base + i) % 4]);
      const wide = (1 << power) + 1;
      const mix = (a, b, t) => a.map((n, k) => n + (b[k] - n) * t);
      const grid = [];
      for (let y = 0; y < wide; y++) {
        for (let x = 0; x < wide; x++) {
          const flat = mix(mix(p0, p1, y / (wide - 1)), mix(p3, p2, y / (wide - 1)), x / (wide - 1));
          const moved = dispverts.at(vertStart + y * wide + x);
          const direction = vector(dispverts, moved), length = dispverts.view.getFloat32(moved + 12, true);
          // A displacement's lightmap is laid out over its grid, not projected.
          grid.push({ pos: flat.map((n, k) => n + direction[k] * length), uv: uv(flat),
            light: [x / (wide - 1) * (extent[0] - 1), y / (wide - 1) * (extent[1] - 1)] });
        }
      }
      const emit = (a, b, c) => {
        const u = a.pos.map((n, k) => b.pos[k] - n), v = a.pos.map((n, k) => c.pos[k] - n);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const length = Math.hypot(...n) || 1;
        const facing = n[0] * planeNormal[0] + n[1] * planeNormal[1] + n[2] * planeNormal[2] < 0 ? -length : length;
        triangle(a, b, c, n.map((value) => value / facing));
      };
      for (let y = 0; y < wide - 1; y++) {
        for (let x = 0; x < wide - 1; x++) {
          const i = x + y * wide, a = grid[i], b = grid[i + 1], c = grid[i + wide], d = grid[i + wide + 1];
          if (i % 2) { emit(a, c, b); emit(b, c, d); }
          else { emit(a, c, d); emit(a, d, b); }
        }
      }
    }
  }
  if (!triangles) throw new Error('This map has no drawable surfaces.');

  const lightmap = atlasOf(patches, lighting.data);
  for (let i = 0; i < lit.length; i += 3) {
    const [uvs, at, patch] = [lit[i], lit[i + 1], lit[i + 2]];
    if (!lightmap) continue;
    const spot = patch < 0 ? null : lightmap.spots[patch];
    uvs[at] = spot ? (spot[0] + uvs[at] + 0.5) / lightmap.width : 0.5 / lightmap.width;
    uvs[at + 1] = spot ? (spot[1] + uvs[at + 1] + 0.5) / lightmap.height : 0.5 / lightmap.height;
  }

  const gameLump = view.getInt32(8 + LUMP.gameLump * 16, true), gameSize = view.getInt32(12 + LUMP.gameLump * 16, true);
  let props = [], files = [];
  try { props = staticProps(buffer, gameLump, gameSize, skipped); }
  catch { skipped.add('damaged static prop list'); }
  try { files = pakFiles(lump(LUMP.pakfile, 1).data, skipped); }
  catch { skipped.add('damaged packed files'); }
  return { version, groups, entities, props, files, lightmap, skipped: [...skipped] };
}

/**
 * Packs every face's light samples into one RGBA image. Samples are ColorRGBExp32;
 * the image holds half their brightness in sRGB, so surfaces can be up to twice over-bright.
 */
function atlasOf(patches, samples) {
  if (!patches.length) return null;
  const width = 1024, spots = [];
  // Texel (0,0) is plain full light, for faces the compiler did not light.
  let x = 4, y = 0, row = 4;
  for (const { extent: [w, h] } of patches) {
    if (x + w + 1 > width) { x = 0; y += row + 1; row = 0; }
    spots.push([x, y]);
    x += w + 1;
    row = Math.max(row, h);
  }
  const height = y + row + 1;
  if (height > 4096) return null;
  const data = new Uint8Array(width * height * 4).fill(255);
  const srgb = (v) => Math.round(255 * Math.min(1, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  data.set([srgb(0.5), srgb(0.5), srgb(0.5), 255]);
  patches.forEach(({ at, extent: [w, h] }, i) => {
    const [left, top] = spots[i];
    // One extra column and row repeat the edge, so filtering does not bleed.
    for (let ty = 0; ty <= h && top + ty < height; ty++) {
      for (let tx = 0; tx <= w && left + tx < width; tx++) {
        const s = at + (Math.min(ty, h - 1) * w + Math.min(tx, w - 1)) * 4;
        const scale = 2 ** ((samples[s + 3] << 24) >> 24) / 255 / 2;
        data.set([srgb(samples[s] * scale), srgb(samples[s + 1] * scale), srgb(samples[s + 2] * scale), 255], ((top + ty) * width + left + tx) * 4);
      }
    }
  });
  return { width, height, data, spots };
}

// Source .bsp geometry reader. A JavaScript port of the loadMap() mesher in
// VBSp.js (https://github.com/MDFL64/vbsp.js, MIT, Copyright (c) 2015 Adam Coggeshall),
// which draws to its own canvas; this returns plain arrays for Three.js instead, and adds UVs.
// Licence text: ./vendor/vbsp.LICENSE
const LUMP = { entities: 0, planes: 1, texdata: 2, verts: 3, texinfo: 6, faces: 7, edges: 12, surfedges: 13, models: 14, dispinfo: 26, dispverts: 33, strings: 43, stringTable: 44 };
const SKIP_FLAGS = 0x2 | 0x4 | 0x40 | 0x80 | 0x200; // sky, sky2d, trigger, nodraw, skip

function entitiesOf(text) {
  return [...text.matchAll(/\{([^{}]*)\}/g)].map(([, body]) => Object.fromEntries(
    [...body.matchAll(/"([^"]*)"\s+"([^"]*)"/g)].map(([, key, value]) => [key, value])));
}

/**
 * Returns { version, groups: Map(material -> {positions, normals, uvs, color}), entities }.
 * Coordinates stay in Source units, Z up.
 */
export function parseBSP(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (buffer.byteLength < 1036 || view.getUint32(0, true) !== 0x50534256) throw new Error('Not a Source .bsp map.');
  const version = view.getInt32(4, true);
  if (version < 19 || version > 21) throw new Error('Unsupported BSP version ' + version + ' (19 to 21 are supported).');
  const lump = (id, size) => {
    const offset = view.getInt32(8 + id * 16, true), length = view.getInt32(12 + id * 16, true);
    if (offset < 0 || length < 0 || offset + length > buffer.byteLength) throw new Error('Damaged .bsp: lump ' + id + ' is outside the file.');
    if (length >= 4 && view.getUint32(offset, true) === 0x414d5a4c) throw new Error('Compressed (LZMA) map lumps are not supported.');
    return { offset, length, count: Math.floor(length / size), at: (i) => {
      if (!(i >= 0 && i < Math.floor(length / size))) throw new Error('Damaged .bsp: index out of range in lump ' + id + '.');
      return offset + i * size;
    } };
  };
  const planes = lump(LUMP.planes, 20), texdata = lump(LUMP.texdata, 32), verts = lump(LUMP.verts, 12), texinfo = lump(LUMP.texinfo, 72);
  const faces = lump(LUMP.faces, 56), edges = lump(LUMP.edges, 4), surfedges = lump(LUMP.surfedges, 4), models = lump(LUMP.models, 48);
  const dispinfo = lump(LUMP.dispinfo, 176), dispverts = lump(LUMP.dispverts, 20), strings = lump(LUMP.strings, 1), table = lump(LUMP.stringTable, 4);
  const entityLump = lump(LUMP.entities, 1);
  const entities = entitiesOf(new TextDecoder().decode(bytes.subarray(entityLump.offset, entityLump.offset + entityLump.length)));
  const vector = (at) => [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)];
  const vertex = (surfedge) => {
    const edge = view.getInt32(surfedges.at(surfedge), true);
    return vector(verts.at(view.getUint16(edges.at(Math.abs(edge)) + (edge < 0 ? 2 : 0), true)));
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
    const model = models.at(modelIndex), first = view.getInt32(model + 40, true), count = view.getInt32(model + 44, true);
    for (let f = first; f < first + count; f++) {
      const face = faces.at(f);
      const info = texinfo.at(view.getInt16(face + 10, true));
      if (view.getInt32(info + 64, true) & SKIP_FLAGS) continue;
      const data = texdata.at(view.getInt32(info + 68, true));
      const nameStart = strings.offset + view.getInt32(table.at(view.getInt32(data + 12, true)), true);
      const nameEnd = bytes.indexOf(0, nameStart);
      const name = new TextDecoder().decode(bytes.subarray(nameStart, nameEnd)).replace(/\\/g, '/').toLowerCase();
      if (name.startsWith('tools/')) continue;
      let group = groups.get(name);
      if (!group) groups.set(name, group = { positions: [], normals: [], uvs: [], color: vector(data).map((n) => Math.sqrt(Math.max(0, Math.min(1, n)))) });
      const size = [view.getInt32(data + 16, true) || 1, view.getInt32(data + 20, true) || 1];
      const axis = (row) => [0, 1, 2, 3].map((k) => view.getFloat32(info + row * 16 + k * 4, true));
      const axes = [axis(0), axis(1)];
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
        }
      };
      const numEdges = view.getInt16(face + 8, true), firstEdge = view.getInt32(face + 4, true);
      const points = Array.from({ length: Math.max(0, numEdges) }, (_, i) => vertex(firstEdge + i));
      const side = view.getUint8(face + 2) ? -1 : 1;
      const planeNormal = vector(planes.at(view.getUint16(face, true))).map((n) => n * side);
      const displacement = view.getInt16(face + 12, true);
      if (displacement < 0) {
        const corners = points.map((pos) => ({ pos, uv: uv(pos) }));
        for (let i = 2; i < corners.length; i++) triangle(corners[0], corners[i - 1], corners[i], planeNormal);
        continue;
      }
      if (points.length !== 4) continue;
      const disp = dispinfo.at(displacement), start = vector(disp);
      const power = view.getInt32(disp + 20, true), vertStart = view.getInt32(disp + 12, true);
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
          const direction = vector(moved), length = view.getFloat32(moved + 12, true);
          grid.push({ pos: flat.map((n, k) => n + direction[k] * length), uv: uv(flat) });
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
  return { version, groups, entities };
}

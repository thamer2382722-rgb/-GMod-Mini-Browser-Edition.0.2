// A tiny generated BSP (a floor, two walls, one player start) for tests. Source units, Z up.
export function makeBSP({ displacement = false } = {}) {
  const lumps = new Map();
  const bytes = (size, fill) => { const b = Buffer.alloc(size); fill?.(b); return b; };
  const verts = [], edges = [[0, 0]], surfedges = [], faces = [], planes = [];
  const quad = (corners, normal) => {
    const first = surfedges.length, base = verts.length;
    verts.push(...corners);
    for (let i = 0; i < 4; i++) { surfedges.push(edges.length); edges.push([base + i, base + (i + 1) % 4]); }
    faces.push({ plane: planes.length, first }); planes.push(normal);
  };
  quad([[-640, -640, 0], [-640, 640, 0], [640, 640, 0], [640, -640, 0]], [0, 0, 1]);
  quad([[640, -640, 0], [640, 640, 0], [640, 640, 192], [640, -640, 192]], [-1, 0, 0]);
  quad([[-640, 640, 0], [-640, -640, 0], [-640, -640, 192], [-640, 640, 192]], [1, 0, 0]);
  const pack = (list, size, write) => bytes(list.length * size, (b) => list.forEach((item, i) => write(b, i * size, item)));
  lumps.set(0, Buffer.from('{ "classname" "worldspawn" }\n{ "classname" "info_player_start" "origin" "0 0 8" "angles" "0 90 0" }\0'));
  lumps.set(1, pack(planes, 20, (b, o, n) => n.forEach((v, i) => b.writeFloatLE(v, o + i * 4))));
  lumps.set(2, bytes(32, (b) => { b.writeFloatLE(0.2, 0); b.writeFloatLE(0.3, 4); b.writeFloatLE(0.1, 8); b.writeInt32LE(0, 12); b.writeInt32LE(64, 16); b.writeInt32LE(64, 20); }));
  lumps.set(3, pack(verts, 12, (b, o, v) => v.forEach((n, i) => b.writeFloatLE(n, o + i * 4))));
  lumps.set(6, bytes(72, (b) => { b.writeFloatLE(1, 0); b.writeFloatLE(1, 20); }));
  lumps.set(7, pack(faces, 56, (b, o, f) => { b.writeUInt16LE(f.plane, o); b.writeInt32LE(f.first, o + 4); b.writeInt16LE(4, o + 8); b.writeInt16LE(0, o + 10); b.writeInt16LE(-1, o + 12); }));
  if (displacement) { // the floor becomes a power-2 displacement raised 16 units
    lumps.get(7).writeInt16LE(0, 12);
    lumps.set(26, bytes(176, (b) => { [-640, -640, 0].forEach((v, i) => b.writeFloatLE(v, i * 4)); b.writeInt32LE(2, 20); }));
    lumps.set(33, bytes(25 * 20, (b) => { for (let i = 0; i < 25; i++) { b.writeFloatLE(1, i * 20 + 8); b.writeFloatLE(16, i * 20 + 12); } }));
  }
  lumps.set(12, pack(edges, 4, (b, o, e) => { b.writeUInt16LE(e[0], o); b.writeUInt16LE(e[1], o + 2); }));
  lumps.set(13, pack(surfedges, 4, (b, o, e) => b.writeInt32LE(e, o)));
  lumps.set(14, bytes(48, (b) => { b.writeInt32LE(0, 40); b.writeInt32LE(faces.length, 44); }));
  lumps.set(43, Buffer.from('dev/test_floor\0'));
  lumps.set(44, bytes(4));
  const header = bytes(1036, (b) => { b.write('VBSP'); b.writeInt32LE(20, 4); });
  let offset = 1036;
  for (const [id, data] of lumps) { header.writeInt32LE(offset, 8 + id * 16); header.writeInt32LE(data.length, 12 + id * 16); offset += data.length; }
  return Buffer.concat([header, ...lumps.values()]);
}

/** Wraps files {path: Buffer} in a GMA v3 archive without checksums. */
export function makeGMA(name, files) {
  const text = (value) => Buffer.from(value + '\0');
  const number = (size, value) => { const b = Buffer.alloc(size); b.writeUIntLE(value, 0, Math.min(size, 6)); return b; };
  const entries = Object.entries(files);
  return Buffer.concat([Buffer.from('GMAD'), number(1, 3), number(8, 0), number(8, 0), text(''), text(name), text(''), text('test'), number(4, 1),
    ...entries.flatMap(([path, data], i) => [number(4, i + 1), text(path), number(8, data.length), number(4, 0)]),
    number(4, 0), ...entries.map(([, data]) => data), number(4, 0)]);
}

// Generated Source files for tests: a map with packed texture, light and a static prop; and a VPK.
import { makeBSP } from './test-bsp.mjs';

export const vmt = (texture) => Buffer.from(`"LightmappedGeneric" { "$basetexture" "${texture}" }`);
export function vtf(rgb, frames = 1) {
  const head = Buffer.alloc(64);
  head.write('VTF\0'); head.writeUInt32LE(7, 4); head.writeUInt32LE(2, 8); head.writeUInt32LE(64, 12);
  head.writeUInt16LE(4, 16); head.writeUInt16LE(4, 18); head.writeUInt16LE(frames, 24); head.writeInt32LE(0, 52); head[56] = 1;
  return Buffer.concat([head, ...Array.from({ length: frames }, (_, f) => Buffer.from(Array(16).fill([rgb[0], rgb[1], f, 255]).flat()))]);
}

/** A stored (uncompressed) ZIP, as maps pack their files. */
export function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(local, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/** makeBSP plus lightmaps (every face half bright), a static prop and packed files. */
export function makeFullBSP({ prop = 'models/test/crate.mdl', packed = {} } = {}) {
  let bsp = makeBSP();
  const lumpAt = (id) => [bsp.readInt32LE(8 + id * 16), bsp.readInt32LE(12 + id * 16)];
  const add = (id, data) => {
    bsp.writeInt32LE(bsp.length, 8 + id * 16); bsp.writeInt32LE(data.length, 12 + id * 16);
    bsp = Buffer.concat([bsp, data]);
  };
  const [faces, size] = lumpAt(7);
  for (let at = faces; at < faces + size; at += 56) { bsp.writeInt32LE(0, at + 20); bsp.writeInt32LE(1, at + 36); bsp.writeInt32LE(1, at + 40); }
  add(8, Buffer.from(Array(4).fill([128, 128, 128, 0]).flat()));
  add(40, zip(packed));
  const sprp = Buffer.alloc(4 + 128 + 4 + 4 + 56);
  sprp.writeInt32LE(1, 0); sprp.write(prop, 4); sprp.writeInt32LE(0, 132); sprp.writeInt32LE(1, 136);
  [100, 50, 0].forEach((v, i) => sprp.writeFloatLE(v, 140 + i * 4));
  sprp[140 + 30] = 6;
  const game = Buffer.alloc(20);
  game.writeInt32LE(1, 0); game.writeUInt32LE(0x73707270, 4); game.writeUInt16LE(10, 10); game.writeUInt32LE(bsp.length + 20, 12); game.writeUInt32LE(sprp.length, 16);
  add(35, Buffer.concat([game, sprp]));
  return bsp;
}

/** A v1 VPK with everything inside the directory file, or split into part _000. */
export function makeVPK(files, { split = false } = {}) {
  const tree = [], data = [];
  const text = (value) => Buffer.from(value + '\0');
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const slash = path.lastIndexOf('/'), dot = path.lastIndexOf('.');
    const entry = Buffer.alloc(18);
    entry.writeUInt16LE(split ? 0 : 0x7fff, 6); entry.writeUInt32LE(offset, 8); entry.writeUInt32LE(content.length, 12); entry.writeUInt16LE(0xffff, 16);
    tree.push(text(path.slice(dot + 1)), text(path.slice(0, slash)), text(path.slice(slash + 1, dot)), entry, text(''), text(''));
    data.push(content);
    offset += content.length;
  }
  const body = Buffer.concat([...tree, text('')]), head = Buffer.alloc(12);
  head.writeUInt32LE(0x55aa1234, 0); head.writeUInt32LE(1, 4); head.writeUInt32LE(body.length, 8);
  return split ? { dir: Buffer.concat([head, body]), part: Buffer.concat(data) } : Buffer.concat([head, body, ...data]);
}

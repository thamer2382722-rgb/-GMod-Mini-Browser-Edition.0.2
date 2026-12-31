// Valve .vpk archives (v1 and v2). Only the directory is read up front; file
// contents are sliced out of the chosen Blobs when they are asked for.

/**
 * dir is the _dir.vpk (or a single .vpk); parts are its numbered pak_000.vpk files.
 * Returns Map(path -> {size, read()}).
 */
export async function openVPK(dir, parts = []) {
  const head = new DataView(await dir.slice(0, 28).arrayBuffer());
  if (head.byteLength < 12 || head.getUint32(0, true) !== 0x55aa1234) throw new Error(dir.name + ' is not a VPK directory file.');
  const version = head.getUint32(4, true), treeSize = head.getUint32(8, true);
  if (version !== 1 && version !== 2) throw new Error('Unsupported VPK version ' + version + '.');
  const headerSize = version === 1 ? 12 : 28;
  if (treeSize > 64 * 1024 * 1024 || headerSize + treeSize > dir.size) throw new Error('Damaged VPK directory.');
  const tree = new Uint8Array(await dir.slice(headerSize, headerSize + treeSize).arrayBuffer());
  const view = new DataView(tree.buffer), decoder = new TextDecoder();
  let at = 0;
  const text = () => {
    const end = tree.indexOf(0, at);
    if (end < 0) throw new Error('Damaged VPK directory.');
    const value = decoder.decode(tree.subarray(at, end));
    at = end + 1;
    return value;
  };
  const volumes = new Map(parts.map((part) => [Number(part.name.match(/_(\d{3})\.vpk$/i)?.[1]), part]));
  const files = new Map();
  for (let ext = text(); ext; ext = text()) {
    for (let folder = text(); folder; folder = text()) {
      for (let name = text(); name; name = text()) {
        const preload = view.getUint16(at + 4, true), volume = view.getUint16(at + 6, true);
        const offset = view.getUint32(at + 8, true), length = view.getUint32(at + 12, true);
        at += 18;
        const early = tree.slice(at, at + preload);
        at += preload;
        const path = (folder === ' ' ? '' : folder + '/') + name + (ext === ' ' ? '' : '.' + ext);
        if (path.startsWith('/') || path.split(/[\\/]/).includes('..')) continue;
        const source = volume === 0x7fff ? dir : volumes.get(volume);
        const start = volume === 0x7fff ? headerSize + treeSize + offset : offset;
        files.set(path.toLowerCase(), {
          path, size: preload + length,
          async read() {
            if (length && !source) throw new Error('Also choose the archive part _' + String(volume).padStart(3, '0') + '.vpk for ' + path + '.');
            const rest = length ? new Uint8Array(await source.slice(start, start + length).arrayBuffer()) : new Uint8Array(0);
            if (rest.length !== length) throw new Error('VPK part is truncated at ' + path + '.');
            const data = new Uint8Array(preload + length);
            data.set(early);
            data.set(rest, preload);
            return data;
          }
        });
      }
    }
  }
  return files;
}

/**
 * The files to import when a VPK is too big to take whole: what is wanted,
 * plus model companions and the textures its materials name.
 */
export async function pickNeeded(files, wanted) {
  const queue = [...wanted].map((path) => path.toLowerCase().replace(/ \(shared animations\)$/, '')), picked = new Map();
  while (queue.length) {
    const path = queue.pop(), file = files.get(path);
    if (!file || picked.has(path)) continue;
    picked.set(path, file);
    const stem = path.replace(/(\.dx90|\.dx80|\.sw)?\.[a-z0-9]+$/, '');
    if (path.endsWith('.mdl')) queue.push(...['.vvd', '.dx90.vtx', '.dx80.vtx', '.phy', '.ani'].map((ext) => stem + ext));
    if (!/\.(mdl|vmt)$/.test(path)) continue;
    const source = new TextDecoder('latin1').decode(await file.read()).toLowerCase();
    if (path.endsWith('.vmt')) {
      for (const [, key, value] of source.matchAll(/\$(basetexture|bumpmap|normalmap)"?\s+"?([^"\r\n]+)/g)) queue.push('materials/' + value.trim().replace(/\\/g, '/').replace(/\.vtf$/, '') + '.vtf');
    } else {
      // A model names its materials and shared animation files as plain strings.
      const names = source.split('\0').filter((value) => value && value.length < 200).map((value) => value.replace(/\\/g, '/'));
      const folders = names.filter((value) => value.startsWith('models/') && value.endsWith('/'));
      for (const name of names) {
        if (name.endsWith('.mdl')) queue.push(name);
        else for (const folder of folders) queue.push('materials/' + folder + name + '.vmt');
      }
    }
  }
  return [...picked.values()];
}

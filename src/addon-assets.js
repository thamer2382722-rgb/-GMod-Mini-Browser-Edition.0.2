// What an imported addon holds, read from its files only. Lua is matched as text and never run.
export const MANIFEST_VERSION = 2;

const MAGIC = { IDST: 'mdl', IDSV: 'vvd', VBSP: 'bsp', 'VTF\0': 'vtf', GMAD: 'gma', 'PK\x03\x04': 'zip', '\x34\x12\xaa\x55': 'vpk' };

/** What a file is, from its first bytes; its name decides only when they say nothing. */
export function detectType(head, name = '') {
  const magic = MAGIC[String.fromCharCode(...head.subarray(0, 4))];
  if (magic) return magic;
  const extension = String(name).toLowerCase().split('.').pop();
  // A downloaded GMA is often LZMA packed: properties byte 0x5d, no GMAD header.
  if (head[0] === 0x5d && !['mdl', 'vvd', 'bsp', 'vtf', 'zip', 'vpk'].includes(extension)) return 'gma';
  return extension;
}

const clean = (path) => String(path || '').replace(/\\/g, '/').toLowerCase();

async function bytesOf(file) {
  const data = file.data ?? file.blob;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  return ArrayBuffer.isView(data) ? data : new Uint8Array(data);
}

/** Header fields of a Source .mdl that classification and dependency checks need. */
export function readMdlHeader(bytes) {
  if (bytes.length < 408 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'IDST') throw new Error('Not a Source .mdl file.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const i32 = (at) => view.getInt32(at, true);
  const text = (at) => {
    if (at < 0 || at >= bytes.length) throw new Error('Damaged .mdl file.');
    const end = bytes.indexOf(0, at);
    return new TextDecoder().decode(bytes.subarray(at, end < 0 ? bytes.length : end));
  };
  const list = (countAt, size, read) => {
    const count = i32(countAt), start = i32(countAt + 4);
    if (count < 0 || count > 1024 || start < 0 || start + count * size > bytes.length) throw new Error('Damaged .mdl file.');
    return Array.from({ length: count }, (_, i) => read(start + i * size));
  };
  return {
    version: i32(4), bones: i32(156), sequences: i32(188), bodyParts: i32(232),
    textures: list(204, 64, (at) => clean(text(at + i32(at)))),
    textureDirs: list(212, 4, (at) => clean(text(i32(at)))),
    includes: list(336, 8, (at) => clean(text(at + i32(at + 4))))
  };
}

/** Which model paths the addon's Lua registers as player models, NPCs or weapon models. */
function definitions(scripts) {
  const found = new Map(); // model path -> role
  const add = (path, role) => { if (!found.has(clean(path))) found.set(clean(path), role); };
  for (const { path, source } of scripts) {
    const code = source.replace(/--\[\[[\s\S]*?\]\]|--[^\n]*|\/\/[^\n]*/g, '');
    for (const [, model] of code.matchAll(/player_manager\.AddValidModel\s*\(\s*["'][^"']*["']\s*,\s*["']([^"']+\.mdl)["']/g)) add(model, 'player');
    for (const [, model] of code.matchAll(/\b(?:View|World)Model\s*=\s*["']([^"']+\.mdl)["']/g)) add(model, 'weapon');
    const npcScript = /list\.Set\s*\(\s*["']NPC["']/.test(code) || (/^lua\/entities\//.test(path) && /ENT\.(?:Base\s*=\s*["'](?:base_ai|base_nextbot|npc_)|Type\s*=\s*["'](?:ai|nextbot))/.test(code));
    if (npcScript) for (const [, model] of code.matchAll(/["'](models\/[^"']+\.mdl)["']/gi)) add(model, 'npc');
  }
  return found;
}

function roleOf(path, header, hasMesh, defined) {
  if (!hasMesh && (header?.sequences > 1 || /(_anm|_anims?|_gestures|_animations)\.mdl$/.test(path))) return ['animation', 'sequences only, no mesh'];
  if (defined.has(path)) return [defined.get(path), 'named by addon Lua'];
  if (/^models\/weapons\/|\/[vwc]_[^/]+\.mdl$/.test(path)) return ['weapon', 'weapon folder or v_/w_/c_ name'];
  if (/^models\/player\//.test(path)) return ['player', 'models/player folder'];
  if (/^models\/(npc|humans)\//.test(path)) return ['npc', 'models/npc or models/humans folder'];
  return ['prop', 'no definition says otherwise'];
}

/**
 * {models, maps, sounds, textures, materials, physics, scripts, missing, unsupported, dependencies}
 * for one addon. Every path stays inside this addon, so equal names in two addons never mix.
 */
export async function buildManifest(addon) {
  const files = new Map((addon.files || []).map((file) => [clean(file.path), file]));
  const paths = [...files.keys()];
  const scripts = [];
  for (const path of paths.filter((path) => path.endsWith('.lua'))) scripts.push({ path, source: new TextDecoder().decode(await bytesOf(files.get(path))) });
  const defined = definitions(scripts);
  const missing = new Set(), unsupported = new Set(), models = [], maps = [];

  for (const path of paths.filter((path) => path.endsWith('.mdl'))) {
    const stem = path.slice(0, -4);
    const vvd = files.has(stem + '.vvd');
    const vtx = ['.dx90.vtx', '.dx80.vtx', '.sw.vtx', '.vtx'].some((ext) => files.has(stem + ext));
    let header = null;
    try { header = readMdlHeader(await bytesOf(files.get(path))); }
    catch (error) { unsupported.add(path + ': ' + error.message); }
    const [role, reason] = roleOf(path, header, vvd || vtx, defined);
    const model = { path: files.get(path).path, name: stem.split('/').pop(), role, reason, physics: files.has(stem + '.phy'), missing: [] };
    if (role !== 'animation') {
      if (!vvd) model.missing.push(stem + '.vvd');
      if (!files.has(stem + '.dx90.vtx') && !files.has(stem + '.vtx')) model.missing.push(stem + '.dx90.vtx');
    }
    model.loadable = !!header && role !== 'animation' && !model.missing.length;
    for (const texture of header?.textures || []) {
      const vmt = header.textureDirs.map((dir) => ('materials/' + dir + texture + '.vmt').replace(/\\/g, '/')).find((name) => files.has(name));
      if (!vmt) { model.missing.push('materials/' + (header.textureDirs[0] || '') + texture + '.vmt'); continue; }
      const source = new TextDecoder().decode(await bytesOf(files.get(vmt))).replace(/\/\/.*$/gm, '');
      const base = source.match(/"?\$basetexture"?\s+"?([^"\r\n]+)/i)?.[1].trim();
      if (base) {
        const vtf = 'materials/' + clean(base).replace(/\.vtf$/, '') + '.vtf';
        if (!files.has(vtf)) model.missing.push(vtf);
      }
    }
    for (const include of header?.includes || []) {
      if (!files.has(include)) model.missing.push(include + ' (shared animations)');
      else unsupported.add('$includemodel animations (' + include + ')');
    }
    model.missing.forEach((name) => missing.add(name));
    models.push(model);
  }
  // Models a script names that the addon does not ship (stock game files, or another addon).
  for (const [path] of defined) if (!files.has(path)) missing.add(path);

  for (const path of paths.filter((path) => path.startsWith('maps/') && path.endsWith('.bsp'))) {
    maps.push({ path: files.get(path).path, name: path.slice(5, -4) });
  }
  if (paths.some((path) => path.endsWith('.pcf'))) unsupported.add('particle files (.pcf)');
  if (paths.some((path) => /\.(smd|qc|dmx|vta)$/.test(path))) unsupported.add('model source files (.smd .qc .dmx .vta) are not loaded');
  if (paths.some((path) => /\.(nav|ain)$/.test(path))) unsupported.add('NPC navigation files (.nav .ain) are not used');
  // A file whose header disagrees with its name would only fail later, so say so now.
  for (const path of paths.filter((path) => /\.(vvd|vtf|bsp)$/.test(path))) {
    const data = files.get(path).data;
    if (!data || data instanceof Blob || typeof data === 'string') continue;
    const head = ArrayBuffer.isView(data) ? data.subarray(0, 4) : new Uint8Array(data, 0, Math.min(4, data.byteLength));
    const expected = path.split('.').pop();
    if (MAGIC[String.fromCharCode(...head)] !== expected) unsupported.add(path + ': the contents are not a ' + expected.toUpperCase() + ' file');
  }
  const ending = (pattern) => paths.filter((path) => pattern.test(path));
  return {
    version: MANIFEST_VERSION, models, maps,
    sounds: ending(/\.(wav|mp3|ogg)$/), textures: ending(/\.vtf$/).length, materials: ending(/\.vmt$/).length,
    physics: ending(/\.phy$/).length, scripts: scripts.length,
    missing: [...missing], unsupported: [...unsupported], dependencies: addon.required || []
  };
}

/** Scans once per installed content; the result is kept in localStorage. */
export async function manifestOf(addon) {
  const key = 'gmm-manifest:' + addon.id;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.version === MANIFEST_VERSION && saved.fingerprint === addon.fingerprint) return saved;
  } catch {}
  const manifest = { ...(await buildManifest(addon)), fingerprint: addon.fingerprint };
  try { localStorage.setItem(key, JSON.stringify(manifest)); } catch {}
  return manifest;
}

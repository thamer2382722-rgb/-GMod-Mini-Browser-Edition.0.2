// Direct Source Engine MDL loading from the installed addon's IndexedDB files.
// Based on gkjohnson/source-engine-model-loader (MIT); VMT materials use a neutral fallback
// because VTF texture decoding is not part of this lightweight browser integration.
import { LoadingManager } from 'three';
import { SourceModelLoader } from './vendor/source-engine/SourceModelLoader.js';

function bytesOf(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  if (value instanceof Blob) return value;
  if (value?.buffer instanceof ArrayBuffer) return value.buffer.slice(value.byteOffset || 0, (value.byteOffset || 0) + value.byteLength);
  return null;
}

export async function loadSourceModelFromAddon(addon, mdlPath) {
  const files = addon?.files || [];
  const byPath = new Map(files.map(file => [String(file.path || '').replace(/\\/g, '/').toLowerCase(), file]));
  const normalized = String(mdlPath || '').replace(/\\/g, '/');
  const stem = normalized.replace(/\.mdl$/i, '');
  const mdl = byPath.get((stem + '.mdl').toLowerCase());
  const vvd = byPath.get((stem + '.vvd').toLowerCase());
  const vtx = byPath.get((stem + '.dx90.vtx').toLowerCase()) || byPath.get((stem + '.vtx').toLowerCase());
  if (!mdl || !vvd || !vtx) throw new Error('Source model needs matching .mdl, .vvd and .dx90.vtx (or .vtx) files.');

  const objectUrls = [];
  const virtualFiles = new Map();
  const wanted = stem.toLowerCase() + '.';
  for (const file of files) {
    const path = String(file.path || '').replace(/\\/g, '/');
    if (!path.toLowerCase().startsWith(wanted) && !/\.vmt$/i.test(path)) continue;
    const raw = bytesOf(file.data ?? file.blob ?? file.content);
    if (!raw) continue;
    const url = URL.createObjectURL(raw instanceof Blob ? raw : new Blob([raw]));
    objectUrls.push(url);
    virtualFiles.set(path.toLowerCase(), url);
  }
  if (!virtualFiles.has((stem + '.dx90.vtx').toLowerCase())) {
    virtualFiles.set((stem + '.dx90.vtx').toLowerCase(), virtualFiles.get((stem + '.vtx').toLowerCase()));
  }

  const prefix = '/__addon__/';
  const manager = new LoadingManager();
  manager.setURLModifier(requested => {
    try {
      const pathname = decodeURIComponent(new URL(requested, location.href).pathname);
      const marker = pathname.indexOf(prefix);
      if (marker >= 0) {
        const remainder = pathname.slice(marker + prefix.length);
        const slash = remainder.indexOf('/');
        const relative = (slash >= 0 ? remainder.slice(slash + 1) : '').replace(/^\/+/, '').toLowerCase();
        const found = virtualFiles.get(relative);
        if (found) return found;
        if (relative.endsWith('.dx90.vtx')) {
          const generic = virtualFiles.get(relative.replace(/\.dx90\.vtx$/i, '.vtx'));
          if (generic) return generic;
        }
      }
    } catch {}
    return requested;
  });

  const baseUrl = 'https://gmod-addon.invalid' + prefix + encodeURIComponent(String(addon.id)) + '/' + stem;
  try {
    const result = await new Promise((resolve, reject) => {
      new SourceModelLoader(manager).load(baseUrl, resolve, undefined, reject);
    });
    result.group.userData.sourceModel = true;
    result.group.userData.sourceModelPath = normalized;
    return result;
  } finally {
    for (const url of objectUrls) URL.revokeObjectURL(url);
  }
}

// Virtual addon filesystem: every enabled addon is mounted under addons/<id>/.
// Only the file table is kept in memory; contents are read from IndexedDB on demand.
import { getAddon, putAddon, forEachAddon } from './addon-library.js';

const mounted = new Map();

function normalizePath(value) {
  const raw = String(value || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw) || raw.split('/').includes('..')) throw new Error('Invalid virtual addon path.');
  return raw.split('/').filter((part) => part && part !== '.').join('/').toLowerCase();
}

function register(record) {
  const files = new Map();
  for (const file of record.files || []) files.set(normalizePath(file.path), { path: file.path, size: file.size });
  if (!files.size) throw new Error('This addon has no readable files to mount.');
  mounted.set(record.id, { id: record.id, name: record.name, fingerprint: record.fingerprint, files });
  return { id: record.id, name: record.name, fileCount: files.size };
}

const changed = (id, state) => window.dispatchEvent(new CustomEvent('gmod-addon-mounts-changed', { detail: { id, mounted: state } }));

export async function mountAddon(id) {
  const record = await getAddon(id);
  if (!record) throw new Error('This addon is no longer installed.');
  const twin = [...mounted.values()].find((entry) => entry.id !== id && record.fingerprint && entry.fingerprint === record.fingerprint);
  if (twin) throw new Error('The same addon is already mounted as "' + twin.name + '".');
  const result = register(record);
  if (record.disabled) { delete record.disabled; await putAddon(record); }
  changed(id, true);
  return result;
}

export async function unmountAddon(id) {
  mounted.delete(id);
  const record = await getAddon(id);
  if (record) { record.disabled = true; await putAddon(record); }
  changed(id, false);
}

export const isAddonMounted = (id) => mounted.has(id);
export const listMountedAddons = () => [...mounted.values()].map((entry) => ({ id: entry.id, name: entry.name, fileCount: entry.files.size }));

export function listMountedFiles(prefix = '') {
  const wanted = String(prefix).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const result = [];
  for (const addon of mounted.values()) {
    for (const [path, file] of addon.files) {
      if (path.startsWith(wanted)) result.push({ path, virtualPath: 'addons/' + addon.id + '/' + path, size: file.size, addonId: addon.id, addonName: addon.name });
    }
  }
  return result;
}

/** Reads addons/<id>/path, or the named path from addonId (default: the last mounted owner). */
export async function readAddonFile(path, addonId) {
  const scoped = String(path).match(/^addons\/([^/]+)\/(.+)$/i);
  const wanted = normalizePath(scoped ? scoped[2] : path);
  const owner = scoped?.[1] || addonId || [...mounted.values()].reverse().find((entry) => entry.files.has(wanted))?.id;
  const entry = mounted.get(owner)?.files.get(wanted);
  if (!entry) return null;
  const file = (await getAddon(owner))?.files.find((item) => item.path === entry.path);
  if (!file) return null;
  return file.data instanceof Blob ? file.data.arrayBuffer() : file.data;
}

export async function restoreMountedAddons() {
  mounted.clear();
  return forEachAddon(register);
}

// Newly imported addons mount straight away.
window.addEventListener('gmod-addon-imported', (event) => {
  try { register(event.detail); changed(event.detail.id, true); }
  catch (error) { console.warn('[Addon VFS] Mount failed:', error); }
});

window.gmodAddonVFS = Object.freeze({ mountAddon, unmountAddon, isAddonMounted, listMountedAddons, listMountedFiles, readAddonFile, restoreMountedAddons });
window.gmodAddonVFSReady = restoreMountedAddons().then(() => changed(null, true)).catch((error) => console.warn('[Addon VFS] Restore failed:', error));

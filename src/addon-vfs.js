// Virtual addon filesystem: GMA contents stay in IndexedDB and are exposed by path.
// This does not extract files onto the device or execute addon Lua automatically.
const DB_NAME = 'gmod-mini-addon-library';
const DB_VERSION = 3;
const STORAGE_KEY = 'gmod-mounted-addon-ids-v1';
const mounted = new Map();
const objectUrls = new Set();

function normalizePath(value) {
  const raw = String(value || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw) || raw.split('/').some(part => part === '..')) {
    throw new Error('Invalid virtual addon path.');
  }
  // GMA packages can contain harmless ./ prefixes or repeated separators.
  const path = raw.split('/').filter(part => part && part !== '.').join('/').toLowerCase();
  if (!path) throw new Error('Invalid virtual addon path.');
  return path;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('addons')) db.createObjectStore('addons', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error || new Error('Could not open addon library.'));
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('addons')) {
        db.close();
        reject(new Error('Addon library is missing its addons store.'));
        return;
      }
      resolve(db);
    };
  });
}

async function getAddon(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('addons', 'readonly');
    const request = tx.objectStore('addons').get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read addon.'));
    tx.oncomplete = () => db.close();
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

function storedIds() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveIds() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...mounted.keys()])); } catch {}
}

function bytesToBlob(value) {
  if (value instanceof Blob) return value;
  if (value instanceof ArrayBuffer) return new Blob([value]);
  if (ArrayBuffer.isView(value)) return new Blob([value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)]);
  if (value?.buffer instanceof ArrayBuffer) return new Blob([value.buffer.slice(value.byteOffset || 0, (value.byteOffset || 0) + value.byteLength)]);
  return null;
}

export async function mountAddon(id) {
  const record = await getAddon(id);
  if (!record) throw new Error('This addon is no longer installed.');
  const files = new Map();
  for (const file of record.files || []) {
    const path = normalizePath(file.path);
    const blob = bytesToBlob(file.data ?? file.blob ?? file.content);
    if (blob) files.set(path, { path, blob, size: file.size || blob.size, addonId: record.id, addonName: record.name });
  }
  if (!files.size) throw new Error('This addon has no readable files to mount.');
  mounted.set(record.id, { id: record.id, name: record.name, files, importedAt: record.importedAt || 0 });
  saveIds();
  window.dispatchEvent(new CustomEvent('gmod-addon-mounts-changed', { detail: { id: record.id, mounted: true } }));
  return { id: record.id, name: record.name, fileCount: files.size };
}

export function unmountAddon(id) {
  const entry = mounted.get(id);
  if (!entry) return false;
  mounted.delete(id);
  for (const [url, owner] of objectUrls) {
    if (owner === id) {
      URL.revokeObjectURL(url);
      objectUrls.delete(url);
    }
  }
  saveIds();
  window.dispatchEvent(new CustomEvent('gmod-addon-mounts-changed', { detail: { id, mounted: false } }));
  return true;
}

export function isAddonMounted(id) {
  return mounted.has(id);
}

export function listMountedAddons() {
  return [...mounted.values()].map(item => ({ id: item.id, name: item.name, fileCount: item.files.size }));
}

export function listMountedFiles(prefix = '') {
  const normalizedPrefix = String(prefix || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const result = new Map();
  // Later-mounted addons take precedence when two addons provide the same path.
  for (const addon of mounted.values()) {
    for (const [path, file] of addon.files) {
      if (path.startsWith(normalizedPrefix)) result.set(path, { path, size: file.size, addonId: file.addonId, addonName: file.addonName });
    }
  }
  return [...result.values()];
}

export function readAddonFile(path) {
  const normalized = normalizePath(path);
  let found = null;
  for (const addon of mounted.values()) {
    const file = addon.files.get(normalized);
    if (file) found = file;
  }
  return found ? found.blob.arrayBuffer() : Promise.resolve(null);
}

export function createAddonFileURL(path) {
  const normalized = normalizePath(path);
  let found = null;
  for (const addon of mounted.values()) {
    const file = addon.files.get(normalized);
    if (file) found = file;
  }
  if (!found) return null;
  const url = URL.createObjectURL(found.blob);
  objectUrls.add([url, found.addonId]);
  return url;
}

export async function restoreMountedAddons() {
  const restored = [];
  for (const id of storedIds()) {
    try { restored.push(await mountAddon(id)); }
    catch { mounted.delete(id); }
  }
  saveIds();
  return restored;
}

window.gmodAddonVFS = Object.freeze({
  mountAddon,
  unmountAddon,
  isAddonMounted,
  listMountedAddons,
  listMountedFiles,
  readAddonFile,
  createAddonFileURL,
  restoreMountedAddons
});

restoreMountedAddons().catch(error => console.warn('[Addon VFS] Restore failed:', error));

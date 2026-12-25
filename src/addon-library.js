// The installed-addon database, shared by the importer, the virtual filesystem and the game.
// Every addon is one record with its own id and its own files; paths never mix.
import { crc32 } from './gma.js';

export const DB_NAME = 'gmod-mini-addon-library';
export const DB_VERSION = 3;

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('addons')) request.result.createObjectStore('addons', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open the addon library.'));
  });
}

async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('addons', mode);
      const request = action(tx.objectStore('addons'));
      tx.oncomplete = () => resolve(request.result);
      // Quota errors abort the transaction without a request error.
      tx.onabort = tx.onerror = () => reject(tx.error || request.error || new Error('Addon storage failed (is the device full?).'));
    });
  } finally { db.close(); }
}

export const listAddonIds = () => run('readonly', (store) => store.getAllKeys());
export const getAddon = (id) => run('readonly', (store) => store.get(id));
export const putAddon = (record) => run('readwrite', (store) => store.put(record));
export const deleteAddon = (id) => run('readwrite', (store) => store.delete(id));

/** Identifies the same content imported twice, whatever the file was called. */
export async function fingerprintOf(record) {
  const lines = [];
  for (const file of record.files || []) {
    const data = file.data instanceof Blob ? await file.data.arrayBuffer() : file.data;
    const crc = file.crc || (data ? crc32(new Uint8Array(data)) : 0);
    lines.push(String(file.path).toLowerCase() + '|' + file.size + '|' + (crc >>> 0));
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(lines.sort().join('\n')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Calls visit(record) for every enabled addon once. One unreadable addon never stops the rest. */
export async function forEachAddon(visit) {
  const seen = new Set(), failed = [];
  for (const id of await listAddonIds()) {
    let name = String(id);
    try {
      const record = await getAddon(id);
      name = record.name || name;
      if (record.disabled) continue;
      if (!record.fingerprint) { record.fingerprint = await fingerprintOf(record); await putAddon(record); }
      if (seen.has(record.fingerprint)) continue;
      seen.add(record.fingerprint);
      await visit(record);
    } catch (error) {
      console.warn('Addon "' + name + '" could not be loaded:', error);
      failed.push(name);
    }
  }
  return failed;
}

/** Adds a new record unless the same content is already installed. */
export async function installAddon(record) {
  record.fingerprint = await fingerprintOf(record);
  for (const id of await listAddonIds()) {
    try {
      const other = await getAddon(id);
      if (!other.fingerprint) { other.fingerprint = await fingerprintOf(other); await putAddon(other); }
      if (other.fingerprint === record.fingerprint) return { record: other, duplicate: true };
    } catch (error) { console.warn('Unreadable addon record', id, error); }
  }
  await putAddon(record);
  navigator.storage?.persist?.().catch(() => {});
  window.dispatchEvent(new CustomEvent('gmod-addon-imported', { detail: record }));
  return { record, duplicate: false };
}

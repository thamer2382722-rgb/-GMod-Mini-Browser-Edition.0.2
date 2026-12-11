const DB_NAME = 'gmod-mini-addons';
const DB_VERSION = 1;
const STORE = 'addons';
const $ = (id) => document.getElementById(id);

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function dbRequest(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error);
  });
}
const getAllAddons = () => dbRequest('readonly', store => store.getAll());
const saveAddon = addon => dbRequest('readwrite', store => store.put(addon));
const deleteAddon = id => dbRequest('readwrite', store => store.delete(id));

function readCString(view, state, limit) {
  const start = state.offset;
  while (state.offset < limit && view.getUint8(state.offset) !== 0) state.offset++;
  if (state.offset >= limit) throw new Error('Invalid GMA: unterminated text field.');
  const bytes = new Uint8Array(view.buffer, view.byteOffset + start, state.offset - start);
  state.offset++;
  return new TextDecoder().decode(bytes);
}
function parseGma(buffer) {
  const view = new DataView(buffer);
  const state = { offset: 0 };
  const need = n => { if (state.offset + n > view.byteLength) throw new Error('GMA file is incomplete or damaged.'); };
  need(5);
  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
  if (magic !== 'GMAD') throw new Error('This is not a valid GMA file (missing GMAD header).');
  state.offset = 4;
  const version = view.getUint8(state.offset++);
  if (version !== 3) throw new Error('Unsupported GMA version: ' + version + '. This importer currently supports version 3.');
  need(16);
  const steamId = view.getBigUint64(state.offset, true).toString(); state.offset += 8;
  const timestamp = Number(view.getBigUint64(state.offset, true)); state.offset += 8;
  const requiredContent = readCString(view, state, view.byteLength);
  const name = readCString(view, state, view.byteLength);
  const description = readCString(view, state, view.byteLength);
  const author = readCString(view, state, view.byteLength);
  need(4);
  const addonVersion = view.getUint32(state.offset, true); state.offset += 4;
  const entries = [];
  while (true) {
    need(4);
    const number = view.getUint32(state.offset, true); state.offset += 4;
    if (number === 0) break;
    const rawPath = readCString(view, state, view.byteLength).replace(/\\/g, '/');
    need(12);
    const sizeBig = view.getBigUint64(state.offset, true); state.offset += 8;
    const crc = view.getUint32(state.offset, true); state.offset += 4;
    if (sizeBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('GMA contains a file too large for this browser.');
    const path = rawPath.replace(/^\.\//, '');
    if (!path || path.startsWith('/') || path.split('/').some(part => part === '..') || /^[a-z]+:/i.test(path)) {
      throw new Error('GMA contains an unsafe file path: ' + rawPath);
    }
    entries.push({ number, path, size: Number(sizeBig), crc });
    if (entries.length > 10000) throw new Error('GMA contains too many files.');
  }
  let dataOffset = state.offset;
  let totalBytes = 0;
  for (const entry of entries) {
    if (dataOffset + entry.size > view.byteLength) throw new Error('GMA file data is truncated.');
    entry.blob = new Blob([buffer.slice(dataOffset, dataOffset + entry.size)]);
    dataOffset += entry.size;
    totalBytes += entry.size;
  }
  return { version, steamId, timestamp, requiredContent, name: name || 'Imported GMA', description, author, addonVersion, entries, totalBytes };
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function supportedSummary(entries) {
  const counts = { models: 0, images: 0, audio: 0, scripts: 0, other: 0 };
  for (const file of entries) {
    const ext = file.path.split('.').pop().toLowerCase();
    if (['glb','gltf','obj'].includes(ext)) counts.models++;
    else if (['png','jpg','jpeg','webp'].includes(ext)) counts.images++;
    else if (['mp3','ogg','wav'].includes(ext)) counts.audio++;
    else if (['lua','js'].includes(ext)) counts.scripts++;
    else counts.other++;
  }
  return counts;
}
async function renderInstalled() {
  const list = $('addon-list');
  if (!list) return;
  const addons = await getAllAddons();
  if (!addons.length) {
    list.innerHTML = '<div class="addon-empty">No addons installed yet.<br>Import a .gma file to get started.</div>';
    return;
  }
  list.innerHTML = addons.sort((a,b) => b.importedAt - a.importedAt).map(addon => {
    const types = supportedSummary(addon.entries);
    return '<article class="addon-card"><div class="addon-card-top"><strong>' + escapeHtml(addon.name) + '</strong><span>' + formatBytes(addon.totalBytes) + '</span></div>' +
      '<p>' + escapeHtml(addon.description || 'No description provided.') + '</p>' +
      '<small>By ' + escapeHtml(addon.author || 'Unknown author') + ' · ' + addon.entries.length + ' files</small>' +
      '<div class="addon-tags">' + types.models + ' models · ' + types.images + ' images · ' + types.audio + ' audio · ' + types.scripts + ' scripts · ' + types.other + ' other</div>' +
      '<button class="addon-remove" data-remove="' + escapeHtml(addon.id) + '">REMOVE</button></article>';
  }).join('');
}
async function importGma(file) {
  if (!file || !file.name.toLowerCase().endsWith('.gma')) throw new Error('Choose a .gma file.');
  if (file.size > 250 * 1024 * 1024) throw new Error('This first version supports GMA files up to 250 MB.');
  const parsed = parseGma(await file.arrayBuffer());
  const id = parsed.steamId + '-' + parsed.timestamp + '-' + file.name + '-' + file.size;
  await saveAddon({ ...parsed, id, originalFileName: file.name, importedAt: Date.now() });
  return parsed;
}

function initAddonMenu() {
  if ($('addons-menu')) return;
  const modal = document.createElement('section');
  modal.id = 'addons-menu';
  modal.innerHTML = '<div class="addons-panel" role="dialog" aria-modal="true" aria-labelledby="addons-title">' +
    '<header class="addons-header"><div><small>GMod Mini Browser Edition</small><h2 id="addons-title">ADDONS</h2></div><button id="addons-close" aria-label="Close">✕</button></header>' +
    '<p class="addons-intro">Import Garry’s Mod .gma packages. Files are stored on this device.</p>' +
    '<label class="addon-import" for="addon-file">＋ IMPORT GMA FILE</label><input id="addon-file" type="file" accept=".gma,application/octet-stream" hidden>' +
    '<div id="addon-status" role="status"></div><h3>INSTALLED ADDONS</h3><div id="addon-list"></div>' +
    '<p class="addon-note">GMA files are unpacked and catalogued. Source Engine models, materials, maps and Lua scripts may need conversion or compatible browser implementations before they work in-game. Imported scripts are never executed.</p>' +
    '</div>';
  document.body.appendChild(modal);
  const open = () => { modal.classList.add('open'); renderInstalled().catch(showError); };
  const close = () => modal.classList.remove('open');
  $('addons-open')?.addEventListener('click', open);
  $('addons-close').addEventListener('click', close);
  modal.addEventListener('click', event => { if (event.target === modal) close(); });
  $('addon-file').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const status = $('addon-status');
    status.textContent = 'Reading and importing ' + file.name + '…';
    try {
      const addon = await importGma(file);
      status.textContent = 'Imported ' + addon.name + ' — ' + addon.entries.length + ' files (' + formatBytes(addon.totalBytes) + ').';
      await renderInstalled();
    } catch (error) { status.textContent = error.message || 'Could not import this GMA.'; }
    event.target.value = '';
  });
  $('addon-list').addEventListener('click', async event => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    await deleteAddon(button.dataset.remove);
    await renderInstalled();
  });
  function showError(error) { $('addon-status').textContent = error.message || String(error); }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAddonMenu);
else initAddonMenu();

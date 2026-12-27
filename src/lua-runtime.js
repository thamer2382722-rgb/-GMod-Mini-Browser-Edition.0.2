// Browser-side bridge to an isolated Fengari Lua worker.
// Addon Lua never receives DOM, fetch, storage, or JavaScript interop objects.
export class LuaSWEP {
  constructor(worker, metadata, folder) {
    this.worker = worker;
    this.metadata = metadata;
    this.folder = folder;
    this.nextId = 1;
    this.pending = new Map();
    worker.addEventListener('message', event => {
      const message = event.data || {};
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
    });
    worker.addEventListener('error', event => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(event.message || 'Lua worker crashed.'));
      }
      this.pending.clear();
    });
  }
  request(type, payload = {}, timeout = 1800) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.worker.terminate();
        reject(new Error('Lua execution exceeded the time limit; the sandbox was stopped.'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, type, ...payload });
    });
  }
  async invoke(method) {
    if (!['PrimaryAttack','SecondaryAttack','Reload','Deploy','Holster','Think'].includes(method)) {
      throw new Error('This SWEP action is not available in the browser runtime.');
    }
    const result = await this.request('invoke', { method }, 1000);
    if (!result.ok) throw new Error(result.error || 'Lua SWEP action failed.');
    return result.events || [];
  }
  /** Spawns this entity runtime's class at a Source position. */
  async spawn(position) {
    const result = await this.request('spawn', { position }, 4000);
    if (!result.ok) throw new Error(result.error || 'Entity spawn failed.');
    return result;
  }
  /** One game tick: runs Think, timers and whichever buttons are pressed. */
  async step(input) {
    const result = await this.request('step', input, 1500);
    if (!result.ok) throw new Error(result.error || 'Lua SWEP tick failed.');
    return result;
  }
  dispose() {
    this.worker.terminate();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Lua weapon runtime was closed.'));
    }
    this.pending.clear();
  }
}

/** options.durations(metadata) -> {sequence: seconds}; options.now is the game clock in seconds. */
export async function loadLuaSWEP(addon, weaponFolder, options = {}) {
  const files = (addon?.files || []).filter(file => /\.lua$/i.test(file.path || ''));
  const folder = String(weaponFolder || '').replace(/\\/g, '/').replace(/\/$/, '');
  // A weapon is either one file (lua/weapons/name.lua) or a folder.
  const single = folder.toLowerCase().endsWith('.lua');
  const prefix = single ? folder.toLowerCase() : folder.toLowerCase() + '/';
  const sourceFiles = [];
  let total = 0;
  for (const file of files) {
    const path = String(file.path || '').replace(/\\/g, '/');
    const lower = path.toLowerCase();
    // Keep the SWEP folder plus autorun/shared support scripts; cap source size.
    if (!(lower.startsWith(prefix) || lower.startsWith('lua/autorun/') || lower.startsWith('lua/entities/') || lower.startsWith('lua/effects/'))) continue;
    let source = '';
    const data = file.data ?? file.blob ?? file.content;
    if (typeof file.source === 'string') source = file.source;
    if (!source && typeof data === 'string') source = data;
    else if (!source && data instanceof Blob) source = await data.text();
    else if (!source && data instanceof ArrayBuffer) source = new TextDecoder().decode(data);
    else if (!source && ArrayBuffer.isView(data)) source = new TextDecoder().decode(data);
    else if (!source && data?.buffer instanceof ArrayBuffer) source = new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength));
    if (!source) continue;
    total += new TextEncoder().encode(source).length;
    if (total > 2 * 1024 * 1024) throw new Error('This SWEP Lua package exceeds the 2 MB sandbox limit.');
    sourceFiles.push({ path, source });
  }
  if (!sourceFiles.some(file => file.path.toLowerCase().startsWith(prefix))) {
    throw new Error('No Lua source files were found in this SWEP folder.');
  }
  const worker = new Worker(new URL('./lua-worker.js?v=shaders-1', import.meta.url));
  const runtime = new LuaSWEP(worker, null, folder);
  try {
    const result = await runtime.request('init', { files: sourceFiles, folder }, 12000);
    if (!result.ok) throw new Error(result.error || 'Lua initialization failed.');
    runtime.metadata = result.metadata;
    const durations = await options.durations?.(result.metadata) || {};
    const setup = await runtime.request('setup', { now: options.now || 0, durations }, 8000);
    if (!setup.ok) throw new Error(setup.error || 'SWEP Initialize failed.');
    // Events raised by Initialize/Deploy, and what they changed.
    runtime.initial = setup;
    runtime.metadata.holdType ||= setup.holdType;
    return runtime;
  } catch (error) {
    runtime.dispose();
    throw error;
  }
}

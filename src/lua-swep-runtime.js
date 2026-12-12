// Compatibility entry point used by the in-game SWEP loader.
import { LuaSWEP } from './lua-runtime.js';

export async function loadSWEP(scripts, options = {}) {
  if (!Array.isArray(scripts) || !scripts.length) throw new Error('No Lua files were supplied.');
  const firstPath = String(scripts[0].path || '').replace(/\\/g, '/');
  const folder = firstPath.split('/').slice(0, -1).join('/').toLowerCase();
  const worker = new Worker(new URL('./lua-worker.js', import.meta.url), { type: 'module' });
  const runtime = new LuaSWEP(worker, null, folder);
  try {
    const result = await runtime.request('init', { files: scripts, folder }, 3000);
    if (!result.ok) throw new Error(result.error || 'Lua SWEP initialization failed.');
    runtime.metadata = result.metadata || {};
    runtime.id = String(options.id || folder);
    runtime.name = runtime.metadata.printName || folder.split('/').pop() || 'Addon SWEP';
    runtime.methods = Object.entries(runtime.metadata.methods || {}).filter(([, available]) => available).map(([name]) => name).join(',');
    return {
      id: runtime.id,
      name: runtime.name,
      methods: runtime.methods,
      metadata: runtime.metadata,
      invoke: method => runtime.invoke(method),
      dispose: () => runtime.dispose()
    };
  } catch (error) {
    runtime.dispose();
    throw error;
  }
}

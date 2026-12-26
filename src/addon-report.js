// What an installed addon contains and what it is missing, from its own files.
const text = (file) => {
  const data = file.data;
  return typeof data === 'string' ? data : data && !(data instanceof Blob) ? new TextDecoder().decode(data) : '';
};
const lower = (file) => String(file.path || '').replace(/\\/g, '/').toLowerCase();

/** {className: {name, path}} for every entity the addon marks Spawnable. */
export function spawnableEntities(files) {
  const found = {};
  for (const file of files || []) {
    const match = lower(file).match(/^lua\/entities\/([^/]+?)(\.lua|\/(?:shared|init|cl_init)\.lua)$/);
    if (!match) continue;
    const source = text(file), [, name, tail] = match;
    const entry = found[name] ||= { name, path: 'lua/entities/' + name + (tail === '.lua' ? '.lua' : ''), spawnable: false };
    if (/\bENT\.Spawnable\s*=\s*true\b/.test(source)) entry.spawnable = true;
    entry.name = source.match(/\bENT\.PrintName\s*=\s*["']([^"'#]+)["']/)?.[1] || entry.name;
  }
  return Object.fromEntries(Object.entries(found).filter(([, entry]) => entry.spawnable));
}

export function describeAddon(addon) {
  const files = addon.files || [], paths = new Set(files.map(lower)), missing = [];
  const unique = (pattern) => new Set([...paths].map((path) => path.match(pattern)?.[1]).filter(Boolean)).size;
  for (const path of paths) {
    if (!path.endsWith('.mdl')) continue;
    const stem = path.slice(0, -4);
    const needs = [!paths.has(stem + '.vvd') && '.vvd', !paths.has(stem + '.dx90.vtx') && !paths.has(stem + '.vtx') && '.vtx'].filter(Boolean);
    if (needs.length) missing.push(stem.split('/').pop() + needs.join(' '));
  }
  for (const file of files) {
    const path = lower(file);
    if (!path.endsWith('.lua')) continue;
    for (const [, target] of text(file).replace(/--[^\n]*/g, '').matchAll(/\binclude\s*\(\s*["']([^"']+)["']/g)) {
      const wanted = target.toLowerCase();
      if (!paths.has(path.replace(/[^/]*$/, '') + wanted) && !paths.has('lua/' + wanted)) missing.push(wanted);
    }
  }
  const counts = [
    ['weapon', unique(/^lua\/weapons\/(?!gmod_tool)([^/]+?)(?:\.lua$|\/(?:init|shared)\.lua$)/)],
    ['tool', unique(/^lua\/weapons\/gmod_tool\/stools\/(.+)\.lua$/)],
    ['entity', unique(/^lua\/entities\/([^/]+?)(?:\.lua$|\/)/)],
    ['effect', unique(/^lua\/effects\/([^/]+?)(?:\.lua$|\/)/)],
    ['NPC script', files.filter((file) => lower(file).endsWith('.lua') && /list\.Set\s*\(\s*["']NPC["']/.test(text(file))).length],
    ['map', unique(/^maps\/(.+)\.bsp$/)],
    ['model', unique(/(.+)\.mdl$/)],
    ['material', unique(/(.+)\.vmt$/)],
    ['particle file', unique(/(.+)\.pcf$/)],
    ['sound', unique(/(.+\.(?:wav|mp3|ogg))$/)],
  ].filter(([, count]) => count);
  const plural = (word, count) => count === 1 ? word : word.endsWith('y') ? word.slice(0, -1) + 'ies' : word + 's';
  let report = counts.map(([word, count]) => count + ' ' + plural(word, count)).join(' · ') || 'No recognized content';
  const notRun = counts.filter(([word]) => ['tool', 'NPC script', 'map', 'particle file'].includes(word)).map(([word]) => word + 's');
  if (notRun.length) report += ' | Stored but not supported: ' + notRun.join(', ');
  if (addon.required?.length) report += ' | Requires: ' + addon.required.join(', ');
  if (missing.length) report += ' | Missing: ' + [...new Set(missing)].slice(0, 6).join(', ') + (new Set(missing).size > 6 ? '…' : '');
  return report;
}

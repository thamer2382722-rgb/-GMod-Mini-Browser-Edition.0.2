#!/usr/bin/env node
/**
 * Validate browser-ready environment assets before they are added to the game.
 * This is a validation gate, not a Source-engine model converter.
 *
 * Accepted package roots:
 *   maps/                 converted map GLB/GLTF and dependencies
 *   models/props/         ordinary non-weapon environment props only
 *   materials/            texture dependencies
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'scenery-bundle');
const allowedRoots = ['maps/', 'models/props/', 'materials/'];
const allowedExtensions = new Set(['.glb', '.gltf', '.bin', '.png', '.jpg', '.jpeg', '.webp']);
const errors = [];
let checked = 0;

function fail(message) {
  errors.push(message);
}

function safeRelative(file) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (!rel || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  return rel;
}

function insideAllowedRoot(rel) {
  return allowedRoots.some(prefix => rel.startsWith(prefix));
}

function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      fail(`Symbolic links are not allowed: ${safeRelative(full) || entry.name}`);
    } else if (entry.isDirectory()) {
      files.push(...walk(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

// A missing bundle is expected until the first scenery conversion is produced.
if (!fs.existsSync(root)) {
  console.log('No scenery bundle is committed yet; validator is ready for the first converted package.');
  process.exit(0);
}

if (!fs.statSync(root).isDirectory()) {
  console.error('::error::Scenery bundle path must be a directory.');
  process.exit(1);
}

const files = walk(root);
const known = new Set(files.map(file => safeRelative(file)).filter(Boolean));

for (const file of files) {
  const rel = safeRelative(file);
  if (!rel) {
    fail('A file resolves outside the package root.');
    continue;
  }
  checked++;

  if (!insideAllowedRoot(rel)) {
    fail(`File is outside approved environment-asset folders: ${rel}`);
    continue;
  }

  const ext = path.extname(rel).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    fail(`Unsupported output file type (${ext || 'no extension'}): ${rel}`);
    continue;
  }

  if (ext === '.glb') {
    const data = fs.readFileSync(file);
    if (data.length < 20 || data.toString('ascii', 0, 4) !== 'glTF') {
      fail(`Invalid GLB header: ${rel}`);
      continue;
    }
    const version = data.readUInt32LE(4);
    const declaredLength = data.readUInt32LE(8);
    if (version !== 2 || declaredLength !== data.length) {
      fail(`Invalid GLB version or declared length: ${rel}`);
    }
  }

  if (ext === '.gltf') {
    let json;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      fail(`Invalid glTF JSON: ${rel}`);
      continue;
    }

    const base = path.posix.dirname(rel);
    const refs = [
      ...(json.buffers || []).map(item => item.uri),
      ...(json.images || []).map(item => item.uri)
    ].filter(uri => typeof uri === 'string' && !/^(data:|https?:)/i.test(uri));

    for (const uri of refs) {
      let decoded;
      try {
        decoded = decodeURIComponent(uri);
      } catch {
        fail(`Malformed dependency URI in ${rel}: ${uri}`);
        continue;
      }
      const resolved = path.posix.normalize(path.posix.join(base, decoded));
      if (resolved.startsWith('../') || path.posix.isAbsolute(resolved) || !known.has(resolved)) {
        fail(`Missing or unsafe glTF dependency in ${rel}: ${uri}`);
      }
    }
  }
}

if (!checked) fail('The scenery package is empty.');
if (errors.length) {
  for (const error of errors) console.error(`::error::${error}`);
  console.error(`Scenery validation failed with ${errors.length} issue(s).`);
  process.exit(1);
}
console.log(`Scenery validation passed: ${checked} file(s) checked in ${root}.`);

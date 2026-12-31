// Source engine .phy (ragdoll collision model): convex solids in bone space,
// per-solid mass and damping, joint limits and the pairs that may touch.
// All points are returned in Source units (inches) in the bone's own axes.
const METRE_TO_UNIT = 1 / 0.0254;

function parseSolid(view, start, size) {
  if (view.getUint32(start, true) !== 0x59485056) throw new Error('Unsupported .phy solid (expected VPHY).');
  // VPHY header (8 bytes), surface header (20), then the IVP compact surface.
  const surface = start + 28;
  const tree = surface + view.getInt32(surface + 32, true);
  const hulls = [];
  const visit = (node) => {
    if (node < start || node + 28 > start + size) throw new Error('Damaged .phy ledge tree.');
    const right = view.getInt32(node, true);
    if (right) { visit(node + 28); visit(node + right); return; }
    const ledge = node + view.getInt32(node + 4, true);
    const points = ledge + view.getInt32(ledge, true);
    const triangles = view.getInt16(ledge + 12, true);
    const indices = [], used = new Map(), vertices = [];
    for (let t = 0; t < triangles; t++) {
      for (let e = 0; e < 3; e++) {
        const index = view.getUint16(ledge + 16 + t * 16 + 4 + e * 4, true);
        if (!used.has(index)) {
          const p = points + index * 16;
          const x = view.getFloat32(p, true), y = view.getFloat32(p + 4, true), z = view.getFloat32(p + 8, true);
          // IVP is Y-down metres: back to Source axes.
          used.set(index, vertices.length);
          vertices.push([x * METRE_TO_UNIT, z * METRE_TO_UNIT, -y * METRE_TO_UNIT]);
        }
        indices.push(used.get(index));
      }
    }
    hulls.push({ vertices, indices });
  };
  visit(tree);
  return hulls;
}

/** Blocks of the trailing key/value text: [name, { key: value | [values] }]. */
function parseText(text) {
  const blocks = [];
  for (const [, type, body] of text.matchAll(/(\w+)\s*\{([^}]*)\}/g)) {
    const values = {};
    for (const [, key, value] of body.matchAll(/"([^"]*)"\s+"([^"]*)"/g)) (values[key] ||= []).push(value);
    blocks.push([type, values]);
  }
  return blocks;
}

export function parsePHY(buffer) {
  const view = new DataView(buffer);
  const headerSize = view.getInt32(0, true), count = view.getInt32(8, true);
  if (headerSize !== 16 || count < 1 || count > 128) throw new Error('Not a Source .phy file.');
  let offset = headerSize;
  const hulls = [];
  for (let i = 0; i < count; i++) {
    const size = view.getInt32(offset, true);
    hulls.push(parseSolid(view, offset + 4, size));
    offset += 4 + size;
  }
  const solids = [], joints = [], pairs = [];
  for (const [type, values] of parseText(new TextDecoder().decode(buffer.slice(offset)))) {
    const text = (key) => values[key]?.[0];
    const number = (key) => Number(text(key));
    if (type === 'solid') {
      solids[number('index')] = {
        name: text('name'), mass: number('mass'), damping: number('damping'), rotdamping: number('rotdamping'),
        volume: number('volume'), hulls: hulls[number('index')]
      };
    } else if (type === 'ragdollconstraint') {
      joints.push({
        parent: number('parent'), child: number('child'),
        min: ['xmin', 'ymin', 'zmin'].map(number), max: ['xmax', 'ymax', 'zmax'].map(number)
      });
    } else if (type === 'collisionrules') {
      for (const pair of values.collisionpair || []) pairs.push(pair.split(',').map(Number));
    }
  }
  if (solids.length !== count || solids.some((solid) => !solid)) throw new Error('.phy text does not describe every solid.');
  return { solids, joints, pairs };
}

/**
 * Hull points in model space. A prop's hulls are stored relative to a bone whose turn
 * varies between models, so each candidate transform is tried against the visible
 * model's bounds. Returns null when none fits, and the caller uses a box.
 * bounds = [min, max]; transforms = functions of [x, y, z].
 */
export function fitHulls(hulls, bounds, transforms) {
  const size = Math.max(...bounds[0].map((min, i) => bounds[1][i] - min), 1);
  let best = null;
  for (const transform of transforms) {
    const moved = hulls.map((hull) => hull.vertices.map(transform));
    const points = moved.flat();
    const error = Math.max(...[0, 1, 2].flatMap((i) => [
      Math.abs(Math.min(...points.map((p) => p[i])) - bounds[0][i]),
      Math.abs(Math.max(...points.map((p) => p[i])) - bounds[1][i])
    ])) / size;
    if (error < 0.3 && (!best || error < best.error)) best = { error, hulls: moved };
  }
  return best?.hulls || null;
}

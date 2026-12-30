// Unit check for the addon scanner and the BSP reader. No browser, no user files.
import assert from 'node:assert/strict';
import { buildManifest } from '../../src/addon-assets.js';
import { parseBSP } from '../../src/bsp.js';
import { makeBSP } from './lib/test-bsp.mjs';

// The smallest header the scanner reads: one material "skin" in models/t/.
function mdl({ sequences = 1 } = {}) {
  const b = Buffer.alloc(600);
  b.write('IDST'); b.writeInt32LE(48, 4); b.writeInt32LE(sequences, 188); b.writeInt32LE(1, 232);
  b.writeInt32LE(1, 204); b.writeInt32LE(408, 208); b.writeInt32LE(64, 408); b.write('skin\0', 472);
  b.writeInt32LE(1, 212); b.writeInt32LE(480, 216); b.writeInt32LE(484, 480); b.write('models\\t\\\0', 484);
  return b;
}
const file = (path, data = Buffer.alloc(4)) => ({ path, data: new Uint8Array(data) });
const model = (path, options) => [file(path + '.mdl', mdl(options)), file(path + '.vvd'), file(path + '.dx90.vtx')];
const lua = `player_manager.AddValidModel( "Guy", "models/t/guy.mdl" )
list.Set( "NPC", "npc_t", { Model = "models/t/soldier.mdl" } )
SWEP.WorldModel = "models/t/gun.mdl"
-- SWEP.ViewModel = "models/t/crate.mdl"
SWEP.ViewModel = "models/weapons/c_stock.mdl"`;
const manifest = await buildManifest({ files: [
  ...model('models/t/crate'), ...model('models/t/guy'), ...model('models/t/soldier'), ...model('models/t/gun'),
  file('models/t/broken.mdl', mdl()), file('models/t/walk_anims.mdl', mdl({ sequences: 9 })),
  file('materials/models/t/skin.vmt', Buffer.from('"VertexLitGeneric" { "$basetexture" "models/t/skin" }')),
  file('lua/autorun/x.lua', Buffer.from(lua)), file('maps/gm_t.bsp', makeBSP()), file('sound/t/a.wav')
] });
const roles = Object.fromEntries(manifest.models.map((m) => [m.name, m.role]));
assert.deepEqual(roles, { crate: 'prop', guy: 'player', soldier: 'npc', gun: 'weapon', broken: 'prop', walk_anims: 'animation' });
assert.equal(manifest.models.find((m) => m.name === 'broken').loadable, false);
assert.ok(manifest.missing.includes('materials/models/t/skin.vtf'), 'missing texture reported');
assert.ok(manifest.missing.includes('models/weapons/c_stock.mdl'), 'missing stock model reported');
assert.deepEqual(manifest.maps.map((m) => m.name), ['gm_t']);
assert.equal(manifest.sounds.length, 1);

const buffer = makeBSP(), bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
const bsp = parseBSP(bytes);
assert.equal(bsp.version, 20);
assert.equal(bsp.groups.get('dev/test_floor').positions.length, 3 * 2 * 3 * 3, 'three quads, two triangles each');
assert.equal(bsp.entities[1].classname, 'info_player_start');
const hill = makeBSP({ displacement: true });
const floor = parseBSP(hill.buffer.slice(hill.byteOffset, hill.byteOffset + hill.length)).groups.get('dev/test_floor');
assert.equal(floor.positions.length, (4 * 4 * 2 + 4) * 3 * 3, 'displaced floor is a 4x4 grid');
assert.equal(floor.positions[2], 16);
assert.equal(floor.normals[2], 1, 'displacement normals face up');
assert.throws(() => parseBSP(bytes.slice(0, 1200)), /outside the file/);
assert.throws(() => parseBSP(new ArrayBuffer(2000)), /Not a Source/);
// The floor's winding must face up (+Z), or the game treats it as a ceiling.
const [ax, ay, , bx, by, , cx, cy] = bsp.groups.get('dev/test_floor').positions;
assert.ok((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0);
console.log('addon assets OK');

// Unit check for the addon scanner and the BSP reader. No browser, no user files.
import assert from 'node:assert/strict';
import { buildManifest } from '../../src/addon-assets.js';
import { parseBSP } from '../../src/bsp.js';
import { makeBSP } from './lib/test-bsp.mjs';
import { makeFullBSP, makeVPK, vmt, vtf } from './lib/test-source.mjs';
import { detectType } from '../../src/addon-assets.js';
import { openVPK, pickNeeded } from '../../src/vpk.js';
import { fitHulls } from '../../src/phy.js';
import { decodeVTF } from '../../src/vtf.js';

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
const whole = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
const full = parseBSP(whole(makeFullBSP({ packed: { 'materials/dev/test_floor.vmt': vmt('dev/test_floor') } })));
assert.deepEqual(full.files.map((f) => f.path), ['materials/dev/test_floor.vmt']);
assert.deepEqual(full.props, [{ model: 'models/test/crate.mdl', pos: [100, 50, 0], angles: [0, 0, 0], solid: true }]);
assert.equal(full.lightmap.width, 1024);
assert.deepEqual(full.skipped, []);
// Every lit corner points inside its own patch, not at the white fallback texel.
const uv = full.groups.get('dev/test_floor').lightUvs;
assert.ok(uv[0] * full.lightmap.width >= 4);

const named = (buffer, name) => Object.assign(new Blob([buffer]), { name });
const content = { 'materials/a/skin.vmt': vmt('a/skin'), 'materials/a/skin.vtf': vtf([9, 9]), 'materials/a/other.vmt': vmt('a/other') };
const split = makeVPK(content, { split: true });
for (const files of [await openVPK(named(makeVPK(content), 'x_dir.vpk')), await openVPK(named(split.dir, 'x_dir.vpk'), [named(split.part, 'x_000.vpk')])]) {
  assert.equal(files.size, 3);
  assert.deepEqual(Buffer.from(await files.get('materials/a/skin.vmt').read()), content['materials/a/skin.vmt']);
  assert.deepEqual((await pickNeeded(files, ['materials/a/skin.vmt'])).map((f) => f.path).sort(), ['materials/a/skin.vmt', 'materials/a/skin.vtf']);
}
await assert.rejects((await openVPK(named(split.dir, 'x_dir.vpk'))).get('materials/a/skin.vmt').read(), /_000\.vpk/);

assert.equal(detectType(new Uint8Array(Buffer.from('GMAD')), 'renamed.zip'), 'gma');
assert.equal(detectType(new Uint8Array([0x34, 0x12, 0xaa, 0x55]), 'x'), 'vpk');
assert.equal(detectType(new Uint8Array([0x5d, 0, 0, 1]), 'ws_123.bin'), 'gma');

const cube = [{ vertices: [[0, 0, 0], [4, 2, 1]] }], quarter = (p) => [-p[1], p[0], p[2]];
assert.deepEqual(fitHulls(cube, [[-2, 0, 0], [0, 4, 1]], [(p) => p, quarter])[0], [[-0, 0, 0], [-2, 4, 1]]);
assert.equal(fitHulls(cube, [[50, 50, 50], [60, 60, 60]], [(p) => p]), null);
assert.equal(decodeVTF(whole(vtf([1, 2], 3)), { frame: 2 }).data[2], 2);
console.log('addon assets OK');

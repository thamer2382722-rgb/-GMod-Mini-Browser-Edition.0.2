// Spawns both citizens in the real game and checks ground contact, wandering and fleeing.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const hook = `
window.__ready = () => mapReady && isGameStarted() && Boolean(ragdollWorld);
window.__spawn = async () => { for (const item of spawnCatalog.npcs.slice(0, 2)) { await spawnCitizen(item); yaw += 0.5; player.rotation.y = yaw; } return citizens.length; };
window.__npcs = () => citizens.map((n) => {
  const floor = mapData.groundHeight(n.group.position.x, n.group.position.y, n.group.position.z, 1);
  let sole = 1e9;
  n.group.updateMatrixWorld(true);
  n.group.traverse((o) => { if (o.isBone && /toe|foot/i.test(o.name)) sole = Math.min(sole, o.getWorldPosition(new THREE.Vector3()).y - floor); });
  return { state: n.state, action: n.action?.getClip().name, position: n.group.position.toArray(), lift: n.group.position.y - floor, sole,
    away: Math.hypot(n.group.position.x - player.position.x, n.group.position.z - player.position.z) };
});
window.__walk = () => citizens.forEach((n, i) => { n.state = 'walk'; n.timer = 20; n.heading = i * 3; });
window.__drop = () => citizens.forEach((n) => { n.group.position.y += 6; });
window.__face = (i, distance) => { // put citizen i straight ahead of the camera
  const n = citizens[i], d = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
  n.group.position.copy(player.position).addScaledVector(d, distance); n.state = 'idle'; n.timer = 30; n.looked = 2;
  citizens.forEach((o, j) => { if (j !== i) { o.group.position.copy(player.position).addScaledVector(d, -12); o.state = 'idle'; o.timer = 30; } });
  camera.position.copy(player.position); camera.position.y += 1.6;
  camera.lookAt(n.group.position.x, n.group.position.y + 1, n.group.position.z);
};
const press = (type) => document.getElementById('grab').dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true }));
window.__grab = () => { __face(0, 4); Element.prototype.setPointerCapture = () => {}; press('pointerdown'); return citizens[0].held; };
window.__release = () => { press('pointerup'); return citizens[0].held; };
window.__lift = () => { pitch = 0.5; };
window.__punch = (i) => { selectWeapon('hands'); __face(i, 1.6); Element.prototype.setPointerCapture = () => {}; press('pointerdown'); press('pointerup'); return citizens[i].state; };
window.__undo = () => { undoLastSpawn(); return citizens.length; };
window.__look = () => { const p = citizens[0].group.position; cameraMode = 'third'; yaw = Math.atan2(player.position.x - p.x, player.position.z - p.z); pitch = -0.1; };
`;

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 800, height: 400 }, hasTouch: true, serviceWorkers: 'block' });
// Optional local stand-ins for the CDN libraries.
if (process.env.ROUTE) (await import(process.env.ROUTE)).default(context);
await context.route('**/src/main.js*', (route) => route.fulfill({ body: readFileSync('src/main.js', 'utf8') + hook, contentType: 'text/javascript' }));
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
await page.goto('http://127.0.0.1:4173/index.html');
await page.waitForFunction('!!window.__ready', null, { timeout: 120000 });
await page.click('#menu-play');
await page.click('[data-map-id="flatgrass"]');
await page.click('#map-start');
await page.waitForFunction('__ready()', null, { timeout: 180000 });
const npcs = () => page.evaluate('__npcs()');
const until = (expression) => page.waitForFunction(expression, null, { timeout: 90000 }).then(() => true, () => false);
const show = (value) => JSON.stringify(value, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v);

check('both citizens spawn', await page.evaluate('__spawn()') === 2);
check('they land on the ground', await until('__npcs().every((n) => Math.abs(n.lift) < 0.02)'), show(await npcs()));
await page.waitForTimeout(1500);
const start = await npcs();
check('feet touch the floor', start.every((n) => n.sole > -0.1 && n.sole < 0.2), show(start.map((n) => n.sole)));
check('they do not stand inside each other', Math.hypot(start[0].position[0] - start[1].position[0], start[0].position[2] - start[1].position[2]) > 0.6);
await page.evaluate('__walk()');
check('they walk around', await until(`__npcs().every((n, i) => n.action === 'walk' && Math.hypot(n.position[0] - ${show(start.map((n) => n.position))}[i][0], n.position[2] - ${show(start.map((n) => n.position))}[i][2]) > 1.5)`), show(await npcs()));
check('still on the ground while walking', (await npcs()).every((n) => Math.abs(n.lift) < 0.05));
await page.evaluate('__drop()');
check('gravity brings them back down', (await npcs()).every((n) => n.lift > 1) && await until('__npcs().every((n) => Math.abs(n.lift) < 0.02)'));
await page.evaluate('__face(0, 0.8)');
check('touching makes it step back', await until("__npcs()[0].state === 'retreat' && __npcs()[0].away > 0.95"), show((await npcs())[0]));
check('stepping back is not running', (await npcs())[0].action === 'walk');
check('physics gun picks it up', await page.evaluate('__grab()'));
await page.evaluate('__lift()');
check('it hangs in the air while held', await until('__npcs()[0].lift > 0.4'), show((await npcs())[0]));
check('being grabbed does not make it run', !['flee'].includes((await npcs())[0].state));
check('release lets go', await page.evaluate('__release()') === false);
check('it falls back to the ground', await until('Math.abs(__npcs()[0].lift) < 0.02'), show((await npcs())[0]));
check('still not running after release', (await npcs())[0].state !== 'flee');
for (const i of [0, 1]) {
  check('a punch hits citizen ' + i, await page.evaluate(`__punch(${i})`) === 'flee');
  check('citizen ' + i + ' runs away', await until(`__npcs()[${i}].action === 'run' && __npcs()[${i}].away > 5`), show((await npcs())[i]));
}
await page.evaluate('__look()');
await page.waitForTimeout(1500);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
else console.log('IMG npcs', (await page.screenshot({ type: 'jpeg', quality: 45 })).toString('base64'));
check('undo removes one', await page.evaluate('__undo()') === 1);
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
if (results.includes(false)) process.exit(1);
console.log('NPC PASS');

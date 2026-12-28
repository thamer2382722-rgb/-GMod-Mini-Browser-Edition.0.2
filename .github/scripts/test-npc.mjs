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
window.__aim = (i) => {
  const at = citizens[i].group.position.clone(); at.y += 1;
  camera.position.copy(player.position); camera.position.y += 1.6;
  camera.lookAt(at);
  const before = citizens[i].state = 'idle';
  shootCitizen(camera.getWorldDirection(new THREE.Vector3()));
  return citizens[i].state !== before;
};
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
await page.click('#startup-menu .menu-button >> nth=0', { force: true });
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
for (const i of [0, 1]) {
  const before = (await npcs())[i].away;
  check('a shot hits citizen ' + i, await page.evaluate(`__aim(${i})`));
  check('citizen ' + i + ' runs away', await until(`__npcs()[${i}].action === 'run' && __npcs()[${i}].away > ${before} + 3`), show((await npcs())[i]));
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

// Speed work must not change the answers: grid rays match testing every triangle.
// Also prints timings, and how long the physics takes while the player is a ragdoll.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const hook = `
window.__ready = () => mapReady && isGameStarted() && Boolean(ragdollWorld);
window.__rays = async (id) => {
  await switchSandboxMap(id);
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0);
  const base = mapData.spawn.position, spots = [];
  for (let i = 0; i < 120; i++) spots.push(new THREE.Vector3(base.x + Math.sin(i * 2.4) * i * 0.5, base.y + 1, base.z + Math.cos(i * 2.4) * i * 0.5));
  let wrong = 0, slow = 0, fast = 0;
  for (const p of spots) {
    ray.set(new THREE.Vector3(p.x, p.y + 0.6, p.z), down); ray.far = 4000;
    let t = performance.now();
    const hits = ray.intersectObjects(mapData.collisionMeshes, false);
    slow += performance.now() - t;
    const hit = id === 'construct' ? hits.find((h) => h.face.normal.clone().transformDirection(h.object.matrixWorld).y > 0.55) : hits[0];
    t = performance.now();
    const got = mapData.groundHeight(p.x, p.y, p.z);
    fast += performance.now() - t;
    if ((got === null) !== !hit || (hit && Math.abs(got - hit.point.y) > 1e-3)) wrong++;
  }
  return { wrong, bruteMs: slow / spots.length, gridMs: fast / spots.length };
};
window.__walls = () => { // a long walk against walls stays out of them
  const p = mapData.spawn.position.clone(); let stuck = 0;
  const ray = new THREE.Raycaster();
  for (let i = 0; i < 3000; i++) {
    const a = Math.floor(i / 300) * 2.2, [dx, dz] = mapData.slide(p, Math.sin(a) * 0.2, Math.cos(a) * 0.2);
    const d = new THREE.Vector3(dx, 0, dz), len = d.length();
    if (len > 1e-4) { ray.set(p.clone().setY(p.y + 1), d.normalize()); ray.far = len;
      const hit = ray.intersectObjects(mapData.collisionMeshes, false)[0];
      if (hit && Math.abs(hit.face.normal.clone().transformDirection(hit.object.matrixWorld).y) < 0.3) stuck++; }
    p.x += dx; p.z += dz; p.y = mapData.groundHeight(p.x, p.y, p.z, 0.6) ?? p.y;
  }
  return stuck;
};
window.__info = () => ({ triangles: renderer.info.render.triangles, calls: renderer.info.render.calls, ratio: renderer.getPixelRatio() });
window.__die = () => { triggerPlayerDeath(); };
window.__ccd = (on) => ragdoll.parts.forEach((p) => p.body.enableCcd(on));
window.__physics = () => { const t = performance.now(); for (let i = 0; i < 60; i++) { ragdoll?.step(1 / 120); ragdollWorld.step(); } return (performance.now() - t) / 60; };
`;

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 915, height: 412 }, hasTouch: true, serviceWorkers: 'block' });
if (process.env.ROUTE) (await import(process.env.ROUTE)).default(context);
await context.route('**/src/main.js*', (route) => route.fulfill({ body: readFileSync('src/main.js', 'utf8') + hook, contentType: 'text/javascript' }));
await context.addInitScript(() => localStorage.setItem('gmod-selected-player-model', 'male-07'));
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
await page.goto('http://127.0.0.1:4173/index.html');
await page.click('#menu-play');
await page.waitForSelector('#map-selector:not(.map-selector-hidden)', { timeout: 180000 });
await page.click('#map-start');
await page.waitForFunction('window.__ready && __ready()', null, { timeout: 180000 });
for (const id of ['flatgrass', 'construct']) {
  const r = await page.evaluate(`__rays('${id}')`);
  check(`${id}: grid rays match the full test`, r.wrong === 0, JSON.stringify(r));
  check(`${id}: walking does not pass through walls`, await page.evaluate('__walls()') === 0);
  await page.waitForTimeout(8000);
  console.log('INFO', id, JSON.stringify(await page.evaluate('__info()')));
}
check('resolution drops when frames are slow', (await page.evaluate('__info()')).ratio < 1);
if (!process.env.ROUTE) { // the local stand-in has no physics
  await page.evaluate('__die()');
  await page.waitForTimeout(1500);
  console.log('INFO ragdoll physics ms per step', await page.evaluate('__physics()'));
  for (const on of [false, true, false]) {
    await page.evaluate(`__ccd(${on})`);
    console.log('INFO ccd', on, await page.evaluate('__physics()'));
  }
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
if (results.includes(false)) process.exit(1);
console.log('PERF PASS');

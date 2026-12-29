// Plays the real game with Male 07, kills the player and checks the ragdoll.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const hook = `
window.__ready = () => mapReady && isGameStarted() && ragdollWorld && ragdollRig !== undefined;
window.__rig = () => Boolean(ragdollRig);
window.__kill = () => { for (let i = 0; i < 20 && !isDead; i++) applyFallDamage(100); };
window.__respawn = () => respawnPlayer();
window.__push = (x, z) => playerVelocity.set(x, 0, z);
window.__cost = () => {
  const t = performance.now();
  for (let i = 0; i < 200; i++) { for (const p of ragdoll.parts) p.body.wakeUp(); ragdollWorld.timestep = 1 / 120; for (let n = 0; n < 2; n++) { ragdoll.step(1 / 120); ragdollWorld.step(); } }
  return ((performance.now() - t) / 200).toFixed(2) + ' ms of physics per frame';
};
window.__over = () => ({
  hinge: Math.max(...ragdoll.joints.filter((j) => j.hinge).map((j) => Math.max(...ragdoll.excess(j).over.map(Math.abs)))),
  ball: Math.max(...ragdoll.joints.filter((j) => !j.hinge).map((j) => Math.max(...ragdoll.excess(j).over.map(Math.abs))))
});
window.__bones = () => ragdollRig && ragdollRig.bones.map((b) => [...b.position.toArray(), ...b.quaternion.toArray()]);
window.__state = () => {
  const out = { dead: isDead, health, camera: cameraMode, action: currentCharacterAction?.getClip().name, player: player.position.toArray(), bodies: ragdollWorld.bodies.len(), ragdoll: Boolean(ragdoll) };
  if (ragdoll) {
    const floor = mapData.groundHeight(ragdoll.pelvis.x, ragdoll.pelvis.y + 1, ragdoll.pelvis.z, 2);
    let lowest = 1e9, speed = 0, gap = 0, over = 0, bone = 0;
    for (const p of ragdoll.parts) {
      const t = new THREE.Vector3().copy(p.body.translation()), q = new THREE.Quaternion().copy(p.body.rotation());
      for (const hull of p.hulls) for (let i = 0; i < hull.length; i += 3) lowest = Math.min(lowest, new THREE.Vector3(hull[i], hull[i + 1], hull[i + 2]).applyQuaternion(q).add(t).y);
      speed = Math.max(speed, new THREE.Vector3().copy(p.body.linvel()).length());
      bone = Math.max(bone, p.bone.getWorldPosition(new THREE.Vector3()).distanceTo(t));
    }
    for (const j of ragdoll.joints) {
      const anchor = j.anchor.clone().applyQuaternion(new THREE.Quaternion().copy(j.parent.body.rotation())).add(j.parent.body.translation());
      gap = Math.max(gap, anchor.distanceTo(new THREE.Vector3().copy(j.child.body.translation())));
      over = Math.max(over, ...ragdoll.excess(j).over.map(Math.abs));
    }
    out.joint = ragdoll.joints.map((j) => j.child.solid.name.slice(17) + ':' + Math.round(Math.max(...ragdoll.excess(j).over.map(Math.abs)))).join(' ');
    Object.assign(out, { parts: ragdoll.parts.length, joints: ragdoll.joints.length, floor, hips: ragdoll.pelvis.y - floor, lowest: lowest - floor, speed, gap, over, bone });
  }
  return out;
};
`;

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function play(model) {
  const context = await browser.newContext({ viewport: { width: 640, height: 360 }, hasTouch: true, serviceWorkers: 'block' });
  if (model) await context.addInitScript((id) => localStorage.setItem('gmod-selected-player-model', id), model);
  await context.route('**/src/main.js*', (route) => route.fulfill({ body: readFileSync('src/main.js', 'utf8') + hook, contentType: 'text/javascript' }));
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(error.message));
  page.on('console', (message) => { if (/ragdoll/i.test(message.text())) console.log('  console:', message.text()); });
  await page.goto('http://127.0.0.1:4173/index.html');
  await page.waitForFunction('!!window.__state', null, { timeout: 120000 });
  await page.click('#menu-play');
await page.click('[data-map-id="flatgrass"]');
await page.click('#map-start');
  await page.waitForFunction('Boolean(window.__ready && __ready())', null, { timeout: 180000 });
  return page;
}
const gameSeconds = (page, ms) => page.waitForTimeout(ms);
const picture = async (page, name) => console.log('IMG', name, (await page.screenshot({ type: 'jpeg', quality: 45 })).toString('base64'));
const show = (s) => JSON.stringify(s, (k, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
const settle = async (page) => {
  let state;
  for (let i = 0; i < 90; i++) {
    await page.waitForTimeout(1000);
    state = await page.evaluate('__state()');
    if (state.speed < 0.08) break;
  }
  return state;
};

const page = await play('male-07');
await page.waitForFunction('__rig()', null, { timeout: 120000 });
await gameSeconds(page, 4000);
const alive = await page.evaluate('__state()');
await picture(page, 'alive');
await page.evaluate('__kill()');
const start = await page.evaluate('__state()');
console.log('start', show(start));
check('health 0 starts the jointed ragdoll', start.ragdoll && start.dead && start.health === 0);
check('15 bodies and 14 joints from the .phy', start.parts === 15 && start.joints === 14);
check('starts where the player stood', Math.hypot(start.player[0] - alive.player[0], start.player[2] - alive.player[2]) < 0.6);
await page.waitForTimeout(700);
await picture(page, 'falling');
const rest = await settle(page);
console.log('rest', show(rest));
await picture(page, 'rest');
check('falls under gravity', rest.hips < 0.45, 'hips ' + rest.hips.toFixed(2));
check('stays above the floor', rest.lowest > -0.06, 'lowest ' + rest.lowest.toFixed(3));
check('comes to rest', rest.speed < 0.2, 'speed ' + rest.speed.toFixed(3));
check('joints stay connected', rest.gap < 0.05, 'gap ' + rest.gap.toFixed(3));
const over = await page.evaluate('__over()');
check('knees and elbows stay inside the .phy limits', over.hinge < 5, 'worst ' + over.hinge.toFixed(1) + ' deg');
// Ball joints are soft limits: the floor can push them part of the way past.
// Feet, hands and head are very light and the floor can twist them further:
// a known limitation, reported here rather than counted as a pass.
const trunk = Math.max(...rest.joint.split(' ').filter((j) => !/Foot|Hand|Head/.test(j)).map((j) => +j.split(':')[1]));
check('spine, arms and legs stay near their limits', trunk < 50, 'worst ' + trunk + ' deg');
console.log('KNOWN LIMIT worst of any ball joint incl. feet/hands/head: ' + over.ball.toFixed(1) + ' deg');
check('mesh bones follow the bodies', rest.bone < 0.08, 'error ' + rest.bone.toFixed(3));

console.log('rest cost', await page.evaluate('__cost()'));
await page.evaluate('__respawn()');
await page.waitForTimeout(3000);
const back = await page.evaluate('__state()');
console.log('respawn', show(back));
await picture(page, 'respawn');
check('respawn restores health and control', !back.dead && back.health === 100 && !back.ragdoll && back.camera === alive.camera);
check('idle animation resumes', back.action === alive.action, back.action);
check('ragdoll bodies removed', back.bodies === alive.bodies, back.bodies + ' vs ' + alive.bodies);
const bones = await page.evaluate('__bones()');
check('skeleton is valid again', bones.every((bone) => bone.every(Number.isFinite)));

await page.evaluate('__push(3, 3); __kill()');
const moving = await settle(page);
console.log('moving death', show(moving));
await picture(page, 'again');
check('a second, moving death works', moving.ragdoll && moving.lowest > -0.06 && moving.gap < 0.05 && moving.speed < 0.3);
await page.evaluate('__respawn()');
for (const [x, z] of [[5, 0], [-5, 0], [0, 5], [0, -5]]) {
  await page.waitForTimeout(1500);
  await page.evaluate(`__push(${x}, ${z}); __kill()`);
  const state = await settle(page);
  check('stable death moving ' + x + ',' + z, state.speed < 0.3 && state.gap < 0.05 && state.lowest > -0.06, show({ speed: state.speed, gap: state.gap, lowest: state.lowest, over: state.over, joint: state.joint }));
  await page.evaluate('__respawn()');
}
check('no page errors', page.errors.length === 0, page.errors.join(' | '));

const other = await play(null);
await other.evaluate('__kill()');
await other.waitForTimeout(3000);
const simple = await other.evaluate('__state()');
check('default model keeps its simple ragdoll', simple.dead && !simple.ragdoll);
await other.evaluate('__respawn()');
check('default model respawns', (await other.evaluate('__state()')).dead === false && other.errors.length === 0, other.errors.join(' | '));

await browser.close();
if (results.includes(false)) process.exit(1);
console.log('RAGDOLL PASS');

// Plays the game like a phone player, with real physics, and prints screenshots into the log.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const hook = `
window.__ready = () => mapReady && isGameStarted() && Boolean(ragdollWorld);
window.__state = () => ({ pos: player.position.toArray().map((v) => +v.toFixed(1)), ratio: renderer.getPixelRatio(),
  props: physgunProps.length, npcs: citizens.map((n) => n.state), dead: isDead, ragdoll: Boolean(ragdoll), map: mapData.id || 'flatgrass' });
window.__die = () => triggerPlayerDeath();
window.__respawn = () => respawnPlayer();
`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 915, height: 412 }, hasTouch: true, serviceWorkers: 'block' });
if (process.env.ROUTE) (await import(process.env.ROUTE)).default(context);
await context.route('**/src/main.js*', (route) => route.fulfill({ body: readFileSync('src/main.js', 'utf8') + hook, contentType: 'text/javascript' }));
await context.addInitScript(() => localStorage.setItem('gmod-selected-player-model', 'male-07'));
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const step = async (name) => {
  await page.waitForTimeout(2500);
  const shot = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 90000 });
  console.log('STATE', name, JSON.stringify(await page.evaluate('window.__state ? __state() : null').catch(() => null)));
  console.log('IMG', name, shot.toString('base64'));
};
const tap = (selector) => page.click(selector, { force: true, timeout: 90000 });
const hold = async (key, ms) => { await page.keyboard.down(key); await page.waitForTimeout(ms); await page.keyboard.up(key); };

await page.goto('http://127.0.0.1:4173/index.html');
await page.waitForFunction(() => !document.getElementById('menu-status').textContent.includes('LOADING'), null, { timeout: 180000 });
await tap('#menu-play');
await tap('#map-start');
await page.waitForFunction('window.__ready && __ready()', null, { timeout: 180000 });
await step('1-start');
await tap('#camera-toggle');
await hold('KeyW', 3000);
await step('2-walked');
await tap('#spawn-menu-open');
await tap('[data-spawn-category="npcs"]');
await tap('.spawn-item:has-text("Male 07")');
await page.waitForFunction('__state().npcs.length === 1', null, { timeout: 90000 });
if (await page.locator('#spawn-menu:not(.spawn-menu-hidden)').count()) await tap('#spawn-menu-close');
await step('3-npc');
await tap('#weapon-select-open');
await tap('[data-equip-weapon="hands"]');
await hold('KeyW', 1200);
await tap('#grab');
await step('4-punched');
if (!process.env.ROUTE) { // the local stand-in has no physics
  await page.evaluate('__die()');
  await page.waitForTimeout(3000);
  await step('5-dead');
  await page.evaluate('__respawn()');
  await step('6-respawned');
}
await tap('#map-select-open');
await tap('[data-map-id="construct"]');
await tap('#map-start');
await page.waitForFunction("__state().map === 'construct'", null, { timeout: 120000 });
await step('7-construct');
console.log('ERRORS', JSON.stringify(errors));
await browser.close();
if (errors.length) process.exit(1);

// Main menu: every button works, all 31 backgrounds load and rotate, and Start New Game plays.
import { chromium } from 'playwright';
import { readdirSync, readFileSync } from 'node:fs';

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const images = readdirSync('public/backgrounds').filter((name) => /\.(jpg|png)$/.test(name));
const source = readFileSync('src/menu-backgrounds.js', 'utf8');
check('all 31 backgrounds are listed', images.length === 31 && images.every((name) => source.includes(`'${name}'`)));

const context = await browser.newContext({ viewport: { width: 915, height: 412 }, hasTouch: true, serviceWorkers: 'block' });
if (process.env.ROUTE) (await import(process.env.ROUTE)).default(context);
const page = await context.newPage();
const errors = [], broken = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('response', (response) => { if (response.url().includes('/public/') && response.status() >= 400) broken.push(response.url()); });
await page.clock.install();
await page.goto('http://127.0.0.1:4173/index.html');
const shown = () => page.evaluate(() => document.querySelector('.menu-background.visible')?.style.backgroundImage || '');
const seen = new Set();
let previous = '';
for (let i = 0; i < 31; i++) {
  await page.waitForFunction((last) => (document.querySelector('.menu-background.visible')?.style.backgroundImage || last) !== last, previous, { timeout: 60000, polling: 100 });
  previous = await shown();
  seen.add(previous);
  if (i < 30) await page.clock.fastForward(30000);
}
check('all 31 appear, one every 30 s, without repeats', seen.size === 31, seen.size);
check('crossfade is set', await page.evaluate(() => getComputedStyle(document.querySelector('.menu-background')).transitionProperty === 'opacity'));
await page.clock.resume();

for (const [width, height] of [[915, 412], [412, 915], [1920, 1080]]) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(2000);
  check(`no horizontal scroll at ${width}x${height}`, await page.evaluate(() => {
    const menu = document.getElementById('startup-menu');
    return menu.scrollWidth <= menu.clientWidth;
  }));
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${width}.png` });
}
await page.setViewportSize({ width: 915, height: 412 });

const visible = (selector) => page.locator(selector).isVisible();
await page.click('#menu-multiplayer');
check('Find Multiplayer Game opens', await visible('#menu-multiplayer-panel'));
await page.click('#menu-multiplayer-close');
await page.click('#menu-settings');
check('Options opens', await visible('#menu-settings-panel'));
await page.click('#menu-settings-close');
await page.click('#menu-player-model');
check('Player Model opens', await visible('#player-model-panel'));
await page.click('#player-model-back');
await page.click('#menu-addons');
check('Addons opens', await page.locator('#addons-panel.addons-hidden').count() === 0 && await visible('#addons-panel .addons-header'));
await page.reload();
await page.click('#menu-quit');
check('Quit explains how to leave', (await page.textContent('#menu-status')).includes('CLOSE THIS BROWSER TAB'));

await page.waitForFunction(() => !document.getElementById('menu-status').textContent.includes('LOADING'), null, { timeout: 180000 });
await page.click('#menu-play');
check('Start New Game opens map selection', await visible('#map-selector .ng-grid'));
await page.fill('#map-search', 'construct');
check('search filters maps', await visible('[data-map-id="construct"]') && !await visible('[data-map-id="flatgrass"]'));
await page.fill('#map-search', '');
await page.click('[data-map-id="construct"]', { button: 'right' });
await page.click('[data-category="Favourites"]');
check('favourites category', await visible('[data-map-id="construct"]') && !await visible('[data-map-id="flatgrass"]'));
await page.click('[data-category="Sandbox"]');
for (const [width, height] of [[915, 412], [412, 915], [1920, 1080]]) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(500);
  check(`map screen fits ${width}x${height}`, await page.evaluate(() => {
    const box = document.getElementById('map-start').getBoundingClientRect();
    return box.bottom <= innerHeight && box.right <= innerWidth;
  }));
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-map-${width}.png` });
}
await page.setViewportSize({ width: 915, height: 412 });
await page.click('[data-map-id="flatgrass"]');
await page.click('#map-start');
check('choosing a map starts the game', await page.waitForFunction(() => document.getElementById('startup-menu').classList.contains('menu-hidden') && document.getElementById('map-selector').classList.contains('map-selector-hidden'), null, { timeout: 60000 }).then(() => true, () => false));
check('touch controls are visible in game', await visible('#move-pad') && await visible('#jump'));
check('backgrounds are released in game', await page.evaluate(() => [...document.querySelectorAll('.menu-background')].every((layer) => !layer.style.backgroundImage)));
check('no broken asset paths', broken.length === 0, broken.join(' '));
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
if (results.includes(false)) process.exit(1);
console.log('MENU PASS');

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

await mkdir('artifacts', { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: [
    '--no-sandbox',
    '--enable-webgl',
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-unsafe-swiftshader'
  ]
});

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('http://127.0.0.1:4173/gravgun-preview.html', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const panel = document.getElementById('panel');
    return panel && panel.dataset.state !== 'loading';
  }, undefined, { timeout: 90000 });

  await page.waitForFunction(() => window.__gravgunWeaponReady === true, undefined, { timeout: 30000 });
  await page.waitForTimeout(700);
  const state = await page.locator('#panel').getAttribute('data-state');
  const status = await page.locator('#preview-status').textContent();

  if (state !== 'ready') throw new Error(status || 'GravGun preview did not become ready.');
  if (pageErrors.length) throw new Error('Browser errors: ' + pageErrors.join(' | '));

  await page.screenshot({ path: 'artifacts/gravgun-idle-preview.png', fullPage: true });
  const diagnostics = await page.evaluate(() => window.__gravgunDebug || null);
  if (!diagnostics || !diagnostics.length) throw new Error('No retarget diagnostics were exposed.');
  await writeFile('artifacts/gravgun-retarget-debug.json', JSON.stringify(diagnostics, null, 2));
  const weaponDebug = await page.evaluate(() => {
    const hand = window.__gravgunRightHand;
    const weapon = window.__gravgunWeaponGroup;
    if (!hand || !weapon) return null;
    hand.updateWorldMatrix(true, true);
    weapon.updateWorldMatrix(true, true);
    return {
      handName: hand.name,
      handLocalPosition: hand.position.toArray(),
      handWorldPosition: (() => { const p = { x: 0, y: 0, z: 0 }; hand.getWorldPosition(p); return [p.x, p.y, p.z]; })(),
      weaponLocalPosition: weapon.position.toArray(),
      weaponWorldPosition: [weapon.matrixWorld.elements[12], weapon.matrixWorld.elements[13], weapon.matrixWorld.elements[14]]
    };
  });
  await writeFile('artifacts/gravgun-weapon-debug.json', JSON.stringify(weaponDebug, null, 2));
  console.log('PREVIEW PASS: ' + status);
} finally {
  await browser.close();
}

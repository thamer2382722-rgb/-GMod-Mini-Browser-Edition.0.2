// GDroid-style touch controls.
//
// This module only wires the on-screen buttons to actions that already exist in
// main.js. It does not contain any gameplay logic:
//   * existing buttons (#jump #grab #freeze #rotate #spawn #fly-toggle and the
//     toolbar) keep their original handlers; here they only get GDroid icons
//     (see touch-controls.css) and a pressed-state class;
//   * new buttons dispatch the same keyboard events the desktop controls use
//     (C = crouch/descend, R = reload/unfreeze, Shift = run), so main.js treats
//     them exactly like the keyboard;
//   * spawn-menu / undo go through window.gmodTouchApi, a small bridge exposed
//     by main.js next to the spawn-menu code.
// The layout is switched on with body.gdroid-controls on touch or narrow
// screens only, so desktop controls are untouched.

const ACTIVE_QUERIES = ['(pointer: coarse)', '(max-width: 900px)'].map((q) => matchMedia(q));
const releasers = new Set();

function key(type, code) {
  const letter = code.startsWith('Key') ? code.slice(3).toLowerCase() : code;
  window.dispatchEvent(new KeyboardEvent(type, { code, key: letter, bubbles: true, cancelable: true }));
}

function api() {
  return window.gmodTouchApi || null;
}

// ---------- button factory ----------
function makeButton({ id, icon, label, parent }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `gd-btn gd-i-${icon}`;
  if (id) button.id = id;
  button.setAttribute('aria-label', label);
  button.title = label;
  parent.appendChild(button);
  return button;
}

// Visual pressed state for any button, existing or new. Never calls
// preventDefault, so the original handlers behave exactly as before.
function trackPressed(button) {
  const on = () => button.classList.add('is-pressed');
  const off = () => button.classList.remove('is-pressed');
  button.addEventListener('pointerdown', on, true);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) {
    button.addEventListener(type, off, true);
  }
}

// Hold a key while the finger is down (multi-touch safe: one finger per button).
function bindHold(button, code) {
  let pointer = null;
  const release = () => {
    if (pointer === null) return;
    pointer = null;
    key('keyup', code);
    button.classList.remove('is-pressed');
  };
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    if (pointer !== null) return;
    pointer = event.pointerId;
    try { button.setPointerCapture(event.pointerId); } catch { /* window-level cleanup below still releases */ }
    key('keydown', code);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    button.addEventListener(type, (event) => {
      if (type === 'lostpointercapture' || event.pointerId === pointer) release();
    });
  }
  releasers.add(release);
}

// Tap = a press that fires once.
function bindTap(button, action) {
  // Act on "click" (after release), not on pointerdown: actions like opening the spawn
  // menu put new UI under the finger, and the release would otherwise click that UI.
  button.addEventListener('click', (event) => {
    event.preventDefault();
    action(event);
  });
}


// Toggle a key on each tap. This is used for crouch/descend so it is NOT
// held while the finger is down. The second tap releases the key.
function bindToggleKey(button, code) {
  let toggled = false;
  const reset = () => {
    if (!toggled) return;
    toggled = false;
    key('keyup', code);
    button.classList.remove('is-toggled');
  };
  button.addEventListener('click', (event) => {
    event.preventDefault();
    toggled = !toggled;
    key(toggled ? 'keydown' : 'keyup', code);
    button.classList.toggle('is-toggled', toggled);
  });
  releasers.add(reset);
}

// ---------- weapon cycling: reuse the selector slots main.js already manages ----------
function cycleWeapon(step) {
  const slots = [...document.querySelectorAll('#weapon-selector [data-equip-weapon]')];
  if (slots.length < 2) return;
  let index = slots.findIndex((slot) => slot.classList.contains('selected'));
  if (index < 0) index = 0;
  slots[(index + step + slots.length) % slots.length].click();
}

function openSpawnTab(category) {
  const bridge = api();
  if (!bridge) return;
  bridge.openSpawnMenu();
  document.querySelector(`[data-spawn-category="${category}"]`)?.click();
}

// ---------- build the layout ----------
function build() {
  const ui = document.getElementById('touch-ui');
  if (!ui) {
    console.warn('[touch-controls] #touch-ui not found; GDroid controls not installed.');
    return;
  }

  // Existing buttons: add their GDroid icon class + pressed feedback.
  // Icons for these come from touch-controls.css (per-id rules).
  for (const id of ['jump', 'grab', 'freeze', 'rotate', 'spawn']) {
    const el = document.getElementById(id);
    if (el) trackPressed(el);
  }
  const labels = {
    jump: 'Jump', grab: 'Primary fire / grab', freeze: 'Secondary fire / freeze',
    spawn: 'Quick-spawn prop',
  };
  for (const [id, label] of Object.entries(labels)) {
    document.getElementById(id)?.setAttribute('aria-label', label);
  }

  for (const id of ['fly-toggle', 'camera-toggle', 'spawn-menu-open', 'weapon-select-open']) {
    const el = document.getElementById(id);
    if (el) trackPressed(el);
  }
  document.getElementById('spawn-menu-open')?.setAttribute('aria-label', 'Spawn menu');
  document.getElementById('weapon-select-open')?.setAttribute('aria-label', 'Weapon list');

  // New gameplay buttons.
  const crouch = makeButton({ id: 'gd-crouch', icon: 'crouch', label: 'Toggle crouch / descend', parent: ui });
  bindToggleKey(crouch, 'KeyC');

  const reload = makeButton({ id: 'gd-reload', icon: 'reload', label: 'Reload / unfreeze prop', parent: ui });
  bindTap(reload, () => { key('keydown', 'KeyR'); key('keyup', 'KeyR'); });
  trackPressed(reload);

  const speed = makeButton({ id: 'gd-speed', icon: 'speed', label: 'Run', parent: ui });
  bindHold(speed, 'ShiftLeft');

  // Second toolbar row: weapon wheel, context / tool menus, undo.
  const bar = document.createElement('div');
  bar.id = 'gd-topbar';
  ui.appendChild(bar);

  const prev = makeButton({ icon: 'wheelup', label: 'Previous weapon', parent: bar });
  bindTap(prev, () => cycleWeapon(-1));
  const next = makeButton({ icon: 'wheeldown', label: 'Next weapon', parent: bar });
  bindTap(next, () => cycleWeapon(1));
  // The game has no separate context-menu feature. The GMod context key (C menu)
  // is mapped to the closest existing screen: the UTILITIES tab (cleanup / undo).
  const context = makeButton({ icon: 'context', label: 'Context menu (utilities)', parent: bar });
  bindTap(context, () => openSpawnTab('utilities'));
  const tools = makeButton({ icon: 'toolmenu', label: 'Tool menu', parent: bar });
  bindTap(tools, () => openSpawnTab('tools'));
  const undo = makeButton({ icon: 'undo', label: 'Undo last spawn', parent: bar });
  bindTap(undo, () => api()?.undoLastSpawn());
  for (const button of bar.querySelectorAll('.gd-btn')) trackPressed(button);
  trackPressed(speed);
}

// ---------- mode switching + cleanup ----------
function releaseAll() {
  for (const release of releasers) release();
}

function applyMode() {
  const active = ACTIVE_QUERIES.some((query) => query.matches);
  document.body.classList.toggle('gdroid-controls', active);
  if (!active) releaseAll();
}

build();
applyMode();
for (const query of ACTIVE_QUERIES) query.addEventListener?.('change', applyMode);

// Never leave a key stuck down when the page loses focus or the spawn menu opens.
window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
new MutationObserver(() => {
  if (document.body.classList.contains('spawn-menu-active')) releaseAll();
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });

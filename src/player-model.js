import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { retargetSharedAnimations, hasEmbeddedLocomotion } from './source-anim-retarget.js?v=3';

const DB_NAME = 'gmod-player-models';
const STORE = 'models';
const SELECTED_KEY = 'gmod-selected-player-model';
const DEFAULT_ID = 'default-character';
const DEFAULT_URL = './public/models/character_rigged.glb';
const BUILT_IN = [
  { id: DEFAULT_ID, name: 'Default Player Model', source: DEFAULT_URL },
  { id: 'male-07', name: 'Male 07', source: './public/models/male_07.glb' }
];
const PREVIEW_LABELS = {
  idle: 'Idle', walk: 'Walk', run: 'Run', crouchIdle: 'Crouch',
  crouchWalk: 'Crouch walk', jump: 'Jump', land: 'Land',
  gunIdle: 'Gun idle', gunWalk: 'Gun walk', gunRun: 'Gun run'
};
let previewAction = null;
let loadToken = 0;
let dbPromise;
let renderer, scene, camera, controls, mixer, currentRoot, frameId;
let currentSelection = DEFAULT_ID;
let currentModelUrl = DEFAULT_URL;
let initialized = false;

function openDb() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('This browser does not support local model storage.'));
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open model storage.'));
  });
  return dbPromise;
}
async function getRecord(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}
async function putRecord(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readwrite').objectStore(STORE).put(record);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('Could not save this model.'));
  });
}
async function getRecords() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}
export async function getSelectedPlayerModelUrl() {
  const id = localStorage.getItem(SELECTED_KEY) || DEFAULT_ID;
  const builtIn = BUILT_IN.find((entry) => entry.id === id);
  if (builtIn) return builtIn.source;
  const record = await getRecord(id);
  if (!record?.blob) {
    localStorage.setItem(SELECTED_KEY, DEFAULT_ID);
    return DEFAULT_URL;
  }
  return URL.createObjectURL(record.blob);
}

function status(message) {
  const el = document.getElementById('player-model-status');
  if (el) el.textContent = message;
}
function showAnimationButtons(clips) {
  let bar = document.getElementById('player-model-anims');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'player-model-anims';
    bar.className = 'player-model-anims';
    document.getElementById('player-model-status')?.before(bar);
  }
  bar.replaceChildren();
  if (!clips) return;
  const play = (key) => {
    const next = mixer.clipAction(clips[key]);
    next.reset().play();
    if (previewAction && previewAction !== next) previewAction.crossFadeTo(next, 0.2, false);
    previewAction = next;
    for (const button of bar.children) button.classList.toggle('active', button.dataset.anim === key);
  };
  for (const [key, label] of Object.entries(PREVIEW_LABELS)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.anim = key;
    button.textContent = label;
    button.addEventListener('click', () => play(key));
    bar.appendChild(button);
  }
  play('idle');
}
function disposeCurrent() {
  previewAction = null;
  showAnimationButtons(null);
  if (mixer) { mixer.stopAllAction(); mixer = null; }
  if (currentRoot) {
    scene.remove(currentRoot);
    currentRoot.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      mats.forEach((m) => {
        for (const key of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap','aoMap']) {
          if (m[key]) m[key].dispose();
        }
        m.dispose();
      });
    });
    currentRoot = null;
  }
}
function frameModel(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) throw new Error('This GLB has no visible model geometry.');
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = Math.max(size.y, 0.001);
  root.scale.setScalar(1.75 / height);
  root.position.set(-center.x * root.scale.x, -box.min.y * root.scale.y, -center.z * root.scale.z);
  controls.target.set(0, 0.88, 0);
  camera.position.set(2.7, 1.85, 3.7);
  controls.minDistance = 1.4;
  controls.maxDistance = 8;
  controls.update();
}
async function loadPreview(url, name) {
  status('LOADING ' + name.toUpperCase() + '…');
  disposeCurrent();
  const token = ++loadToken;
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(url, (gltf) => {
      try {
        if (token !== loadToken) return resolve(); // a newer selection replaced this one
        currentRoot = gltf.scene;
        currentRoot.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        scene.add(currentRoot);
        frameModel(currentRoot);
        if (!hasEmbeddedLocomotion(gltf.animations)) {
          const root = currentRoot;
          retargetSharedAnimations(root).then((shared) => {
            if (token !== loadToken) return;
            if (!shared) {
              playEmbedded(root, gltf.animations, name);
            } else {
              mixer = new THREE.AnimationMixer(root);
              showAnimationButtons(shared);
              status(name + ' · SHARED SOURCE ANIMATIONS');
            }
            resolve();
          }).catch((error) => {
            if (token === loadToken) playEmbedded(root, gltf.animations, name);
            console.warn(error);
            resolve();
          });
          return;
        }
        playEmbedded(currentRoot, gltf.animations, name);
        resolve();
      } catch (error) { reject(error); }
    }, undefined, reject);
  });
}
function playEmbedded(root, animations, name) {
        if (animations?.length) {
          mixer = new THREE.AnimationMixer(root);
          const idle = animations.find((clip) => /idle|stand/i.test(clip.name)) || animations[0];
          mixer.clipAction(idle).play();
          status(name + ' · PREVIEWING ' + idle.name);
        } else {
          status(name + ' · NO EMBEDDED ANIMATION');
        }
}
function renderList(records) {
  const list = document.getElementById('player-model-list');
  if (!list) return;
  list.replaceChildren();
  const entries = [...BUILT_IN, ...records.map((r) => ({ id: r.id, name: r.name, source: 'stored' }))];
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'player-model-card' + (entry.id === currentSelection ? ' active' : '');
    button.innerHTML = '<span></span><span></span>';
    const label = document.createElement('span');
    label.textContent = entry.name;
    const small = document.createElement('small');
    small.textContent = entry.source === 'stored' ? 'Imported GLB' : 'Included model';
    label.appendChild(small);
    button.replaceChildren(label);
    button.addEventListener('click', async () => {
      currentSelection = entry.id;
      localStorage.setItem(SELECTED_KEY, entry.id);
      currentModelUrl = entry.source === 'stored' ? await getSelectedPlayerModelUrl() : entry.source;
      renderList(records);
      try { await loadPreview(currentModelUrl, entry.name); }
      catch (error) { status(error.message || 'Could not preview this model.'); }
    });
    list.appendChild(button);
  }
}
async function initializeViewer() {
  if (initialized) return;
  const host = document.getElementById('player-model-viewer');
  if (!host) return;
  initialized = true;
  try {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x263943);
    camera = new THREE.PerspectiveCamera(38, 1, 0.05, 100);
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.setSize(host.clientWidth || 640, host.clientHeight || 420);
    host.replaceChildren(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xddeeff, 0x34414a, 2.0));
    const key = new THREE.DirectionalLight(0xffedcf, 2.2);
    key.position.set(3, 6, 4); key.castShadow = true; scene.add(key);
    const fill = new THREE.DirectionalLight(0x9cc9e4, 1.1);
    fill.position.set(-4, 2, -3); scene.add(fill);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.1, 48), new THREE.MeshStandardMaterial({ color: 0x344a55, roughness: 0.92 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.015; floor.receiveShadow = true; scene.add(floor);
    const grid = new THREE.GridHelper(4.2, 28, 0x8799a0, 0x53666f);
    grid.position.y = 0.002; scene.add(grid);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.07;
    controls.minPolarAngle = 0.22; controls.maxPolarAngle = Math.PI * 0.48;
    controls.target.set(0, 0.88, 0);
    const resize = new ResizeObserver(() => {
      const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
      camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h);
    });
    resize.observe(host);
    const clock = new THREE.Clock();
    const animate = () => {
      frameId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      if (mixer) mixer.update(dt);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();
    const selected = localStorage.getItem(SELECTED_KEY) || DEFAULT_ID;
    currentSelection = selected;
    let records = [];
    try { records = await getRecords(); } catch (error) { status(error.message); }
    renderList(records);
    currentModelUrl = await getSelectedPlayerModelUrl();
    const chosen = [...BUILT_IN, ...records].find((r) => r.id === selected);
    await loadPreview(currentModelUrl, chosen?.name || 'Default Player Model');
  } catch (error) {
    status('3D PREVIEW ERROR: ' + (error.message || error));
  }
}
const panel = document.getElementById('player-model-panel');
window.addEventListener('gmod-open-player-model', async () => {
  if (panel) panel.hidden = false;
  await initializeViewer();
});
document.getElementById('player-model-file')?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.glb')) { status('Please choose a .glb file.'); return; }
  if (file.size > 100 * 1024 * 1024) { status('This model is over the 100 MB import limit.'); return; }
  try {
    const id = 'import-' + Date.now().toString(36);
    const name = file.name.replace(/\.glb$/i, '').slice(0, 64) || 'Imported Player';
    await putRecord({ id, name, blob: file, addedAt: Date.now() });
    localStorage.setItem(SELECTED_KEY, id);
    currentSelection = id;
    currentModelUrl = URL.createObjectURL(file);
    const records = await getRecords();
    renderList(records);
    await loadPreview(currentModelUrl, name);
    status(name + ' imported and selected. Press USE THIS PLAYER MODEL to confirm.');
  } catch (error) { status(error.message || 'Could not import this model.'); }
  event.target.value = '';
});
document.getElementById('player-model-apply')?.addEventListener('click', () => {
  status('Selected model saved. It will load when you start the game.');
  document.getElementById('player-model-apply').textContent = 'MODEL SELECTED';
});

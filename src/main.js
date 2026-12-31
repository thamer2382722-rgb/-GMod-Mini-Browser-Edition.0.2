import { parsePHY, fitHulls } from './phy.js';
import { prepareRagdoll, SourceRagdoll } from './source-ragdoll.js';
import { getAddon, forEachAddon } from './addon-library.js';
import { spawnableEntities } from './addon-report.js';
import { manifestOf } from './addon-assets.js';
const ADDON_UNIT = 1.65 / 64; // metres per Source unit, as in addon-weapon-view.js
import { createSky, setupSunShadow, updateShaders, applyGModVisualEffects } from './shaders/gmod-visual-effects.js?v=3';
import './addon-vfs.js';

import * as THREE from 'three';

// Visible startup checkpoint: proves the module graph loaded successfully.
const earlyStartupStatus = document.getElementById('menu-status');
if (earlyStartupStatus) earlyStartupStatus.textContent = 'GAME SCRIPT STARTED — INITIALIZING…';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadGravgunIdleAnimation } from './gravgun-animation.js';
import { retargetSharedAnimations, canonicalBoneName } from './source-anim-retarget.js?v=4';
import { getSelectedPlayerModelUrl } from './player-model.js?v=4';
import { createNpc, removeNpc, hitNpc, pickNpc, updateNpc } from './npc.js?v=2';

import {
  integrateCharacter,
  updateCameraMode
} from './character-loader.js';

import { loadFlatgrassMap, loadConstructMap } from './map-loader.js?v=3';
let multiplayer = null;
let multiplayerLoadPromise = null;

function getMultiplayer() {
  if (!multiplayerLoadPromise) {
    multiplayerLoadPromise = import('./multiplayer.js')
      .then((module) => {
        multiplayer = module.multiplayer;
        return multiplayer;
      })
      .catch((error) => {
        multiplayerLoadPromise = null;
        throw error;
      });
  }
  return multiplayerLoadPromise;
}

// =====================================
// SETTINGS
// =====================================

const turnDegrees = parseFloat(
  new URLSearchParams(location.search).get('turn') ?? '0'
) || 0;

const characterTurn = (turnDegrees * Math.PI) / 180;

const GRAVITY = 19;
const JUMP_POWER = 7.2;
const MAX_STEP_HEIGHT = 0.6;

// =====================================
// SCENE
// =====================================

const scene = new THREE.Scene();

scene.background = new THREE.Color(0x75b5d2);
// Keep distant map geometry blended into the lower, pale sky.
scene.fog = new THREE.Fog(0xeaf1f3, 180, 900);
const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.1,
  1200
);

camera.rotation.order = 'YXZ';
scene.add(camera);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance'
});

renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
renderer.setSize(innerWidth, innerHeight);

renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Slightly richer material response and more natural highlight roll-off.
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const classicSky = createSky(renderer, scene);

document.body.appendChild(renderer.domElement);

// =====================================
// LIGHTING
// =====================================

const hemisphereLight = new THREE.HemisphereLight(0xd9edff, 0x65744b, 0.8);
scene.add(hemisphereLight);

const sun = new THREE.DirectionalLight(0xfff4df, 1.75);
sun.position.set(-25, 45, 20);
sun.castShadow = true;
setupSunShadow(renderer, sun);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 220;
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.025;
sun.shadow.radius = 3;
sun.target.position.set(0, 0, 0);
scene.add(sun);
scene.add(sun.target);

// Map-specific daylight profiles.
// gm_construct values are taken from its original BSP light_environment:
// _light = "242 234 218 560", _ambient = "114 136 148 420",
// pitch = -56, SunSpreadAngle = 6. Three.js uses calibrated intensities
// because Source's 0-255 HDR values are not direct Three.js light units.
function applyMapLighting(mapId) {
  if (mapId === 'construct') {
    hemisphereLight.color.setRGB(114 / 255, 136 / 255, 148 / 255);
    hemisphereLight.groundColor.setHex(0x596b58);
    hemisphereLight.intensity = 0.95;
    sun.color.setRGB(242 / 255, 234 / 255, 218 / 255);
    sun.intensity = 2.05;
    // The BSP's -56 degree sun pitch corresponds to a high daylight sun.
    // Keep the established world-space direction until the GLB converter's
    // Source-to-Three axis mapping is confirmed.
    sun.position.set(-25, 45, 20);
    scene.fog.color.setHex(0xc7d8df);
    scene.fog.near = 260;
    scene.fog.far = 1350;
  } else {
    hemisphereLight.color.setHex(0xd9edff);
    hemisphereLight.groundColor.setHex(0x65744b);
    hemisphereLight.intensity = 0.8;
    sun.color.setHex(0xfff4df);
    sun.intensity = 1.75;
    scene.fog.color.setHex(0xeaf1f3);
    scene.fog.near = 180;
    scene.fog.far = 900;
  }
}

// =====================================
// PLAYER
// =====================================

const player = new THREE.Group();

player.position.set(0, 13.03, 0);
scene.add(player);

const placeholder = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.38, 0.9, 4, 8),
  new THREE.MeshStandardMaterial({
    color: 0x405e8c
  })
);

placeholder.position.y = 0.95;
placeholder.castShadow = true;

player.add(placeholder);

let characterBody = placeholder;

// Gravity Gun view models and procedural presentation animation.
let firstPersonGun = null;
let thirdPersonGun = null;
const weaponGlows = [];

const physgunProps = [];
let heldPhysgunProp = null;
let physgunPrimary = false;
let physgunHoldDistance = 5.5;
let heldNpc = null;
let physgunMobileRotate = false;
let activeWeapon = 'physgun';
let activeAddonSWEP = null; // the selected addon weapon, or null
const addonWeapons = new Map(); // every loaded addon weapon, by slot id
const physgunRaycaster = new THREE.Raycaster();
const physgunNdc = new THREE.Vector2(0, 0);
const physgunDirection = new THREE.Vector3();
const physgunOrigin = new THREE.Vector3();
const physgunEnd = new THREE.Vector3();
const physgunRight = new THREE.Vector3();
const physgunUp = new THREE.Vector3();
// Layered volumetric beam: electric blue outer glow with an icy cyan core.
const physgunBeamGroup = new THREE.Group();
const physgunBeamDirection = new THREE.Vector3();
const physgunBeamMeshes = [
  new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 1, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0x006dff, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })),
  new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 1, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0x087dff, transparent: true, opacity: 0.46, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })),
  new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 1, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0x83dcff, transparent: true, opacity: 0.96, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }))
];
for (const beamPart of physgunBeamMeshes) {
  beamPart.visible = false;
  physgunBeamGroup.add(beamPart);
}
scene.add(physgunBeamGroup);
const physgunImpact = new THREE.Mesh(
  new THREE.SphereGeometry(0.13, 12, 8),
  new THREE.MeshBasicMaterial({ color: 0x55caff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
);
physgunImpact.visible = false;
scene.add(physgunImpact);
const physgunImpactLight = new THREE.PointLight(0x168cff, 1.5, 3.5, 2);
physgunImpact.add(physgunImpactLight);
let weaponTime = 0;
let weaponEquipProgress = 0;
let weaponLoaded = false;
let rightHandBone = null;
let characterModelScale = 1;

// =====================================
// GAME STATE
// =====================================

let yaw = 0;
let pitch = 0;

// Camera look follows input with a subtle, smooth delay.
let cameraYaw = 0;
let cameraPitch = 0;
const LOOK_SMOOTHING = 7.5;

let verticalVelocity = 0;
let grounded = false;
let flyMode = false;
let flyAscend = false;
let health = 100;
let isDead = false;
const FALL_DAMAGE = 10;
const MIN_FALL_DAMAGE_DISTANCE = 2.0;
let airborneStartY = null;
const healthHud = document.getElementById("health-hud");
const healthValue = document.getElementById("health-value");

function updateHealthHud() {
  if (healthValue) healthValue.textContent = String(health);
  healthHud?.style.setProperty('--health-fraction', String(Math.max(0, Math.min(100, health)) / 100));
  if (healthHud) healthHud.classList.toggle("is-low", health <= 20);
}

function applyFallDamage(fallDistance) {
  // Small hops and ordinary jumps do not count as damaging falls.
  if (fallDistance < MIN_FALL_DAMAGE_DISTANCE) return;
  health = Math.max(0, health - FALL_DAMAGE);
  updateHealthHud();
  if (health === 0) triggerPlayerDeath();
}

updateHealthHud();

let moveX = 0;
let moveY = 0;

let cameraMode = 'third';

let mapData = null;
let mapReady = false;
let mapError = null;

// Rapier physics is used for the death ragdoll.
let RAPIER = null;
let ragdollWorld = null;
let ragdollBody = null;
const RAGDOLL_PIVOT_HEIGHT = 0.9;
// Jointed ragdoll from the model's .phy, for models that have one.
const RAGDOLL_PHY = { 'male_07.glb': './public/models/male_07.phy' };
let ragdollRig = null;
let ragdoll = null;
let cameraBeforeDeath = null;
const playerVelocity = new THREE.Vector3();
const lastPlayerPosition = new THREE.Vector3();

async function loadRagdollRig(modelUrl, model) {
  const phyUrl = RAGDOLL_PHY[String(modelUrl).split(/[?#]/)[0].split('/').pop()];
  if (!phyUrl) return;
  const response = await fetch(phyUrl);
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + phyUrl);
  ragdollRig = prepareRagdoll(model, parsePHY(await response.arrayBuffer()));
}

function stopPlayerRagdoll() {
  if (ragdollBody && ragdollWorld) {
    try { ragdollWorld.removeRigidBody(ragdollBody); } catch {}
    ragdollBody = null;
  }
  if (!ragdoll) return;
  ragdoll.dispose();
  ragdoll = null;
  if (cameraBeforeDeath) cameraMode = cameraBeforeDeath;
  // The animations take the skeleton back.
  characterMixer?.stopAllAction();
  currentCharacterAction = null;
  playCharacterAnimation('idle');
}

const mapPhysicsBodies = [];

function rebuildMapPhysicsColliders() {
  if (!ragdollWorld || !mapData) return;

  for (const body of mapPhysicsBodies) {
    try { ragdollWorld.removeRigidBody(body); } catch {}
  }
  mapPhysicsBodies.length = 0;

  for (const mesh of mapData.collisionMeshes) {
    const geometry = mesh.geometry;
    const position = geometry?.attributes?.position;
    if (!position || position.count < 3) continue;

    mesh.updateWorldMatrix(true, false);
    const vertices = new Float32Array(position.count * 3);
    const point = new THREE.Vector3();

    for (let i = 0; i < position.count; i++) {
      point.set(position.getX(i), position.getY(i), position.getZ(i));
      point.applyMatrix4(mesh.matrixWorld);
      vertices[i * 3] = point.x;
      vertices[i * 3 + 1] = point.y;
      vertices[i * 3 + 2] = point.z;
    }

    let indices;
    if (geometry.index) {
      indices = Uint32Array.from(geometry.index.array);
    } else {
      indices = new Uint32Array(position.count);
      for (let i = 0; i < position.count; i++) indices[i] = i;
    }

    try {
      const fixed = ragdollWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const collider = RAPIER.ColliderDesc.trimesh(vertices, indices);
      collider.setFriction(0.9);
      ragdollWorld.createCollider(collider, fixed);
      mapPhysicsBodies.push(fixed);
    } catch (error) {
      console.warn('Skipped a map physics collider:', error);
    }
  }
}

async function initializeRagdollPhysics() {
  // Load optional physics in the background after the map is playable.
  const rapierModule = await import('@dimforge/rapier3d-compat');
  RAPIER = rapierModule.default;
  await RAPIER.init();
  ragdollWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  rebuildMapPhysicsColliders();
}

function startPlayerRagdoll() {
  if (!ragdollWorld || ragdollBody || ragdoll) return;

  if (ragdollRig) {
    const floor = mapData?.groundHeight(player.position.x, player.position.y + 2, player.position.z, 2);
    try {
      ragdoll = new SourceRagdoll(RAPIER, ragdollWorld, ragdollRig, {
        velocity: playerVelocity.clone().clampLength(0, 8), floorY: floor ?? null
      });
      // The fall is seen from outside.
      cameraBeforeDeath = cameraMode;
      cameraMode = 'third';
      return;
    } catch (error) {
      console.warn('Jointed ragdoll failed, using the simple one:', error);
    }
  }

  // A physical capsule tips and tumbles while the character's death
  // animation supplies the articulated body pose.
  const floorY = mapData?.groundHeight(
    player.position.x,
    player.position.y + 2,
    player.position.z,
    2
  );
  // Keep the capsule's bottom just above the map surface.
  const centerY = Math.max(
    player.position.y + RAGDOLL_PIVOT_HEIGHT + 0.12,
    floorY === null || floorY === undefined
      ? -Infinity
      : floorY + RAGDOLL_PIVOT_HEIGHT + 0.12
  );
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(player.position.x, centerY, player.position.z)
    .setRotation({
      x: player.quaternion.x,
      y: player.quaternion.y,
      z: player.quaternion.z,
      w: player.quaternion.w
    })
    .setCanSleep(false)
    .setLinearDamping(0.35)
    .setAngularDamping(0.8);

  ragdollBody = ragdollWorld.createRigidBody(bodyDesc);

  const colliderDesc = RAPIER.ColliderDesc.capsule(0.62, 0.29)
    .setFriction(1.0)
    .setRestitution(0.02);
  ragdollWorld.createCollider(colliderDesc, ragdollBody);

  ragdollBody.applyImpulse({ x: 0, y: 0.7, z: 0 }, true);
  ragdollBody.applyTorqueImpulse({
    x: 2.4 * Math.cos(yaw),
    y: 0.35,
    z: -2.4 * Math.sin(yaw)
  }, true);
}

// =====================================
// LOADING SCREEN
// =====================================

const loadingScreen = document.getElementById('loading');

let loadingFinished = false;
let loadingTimeout;

function finishLoading() {
  if (loadingFinished) return;

  loadingFinished = true;

  if (loadingTimeout) {
    clearTimeout(loadingTimeout);
  }

  if (loadingScreen) {
    loadingScreen.style.display = 'none';
  }
}

loadingTimeout = setTimeout(finishLoading, 15000);

// =====================================
// STARTUP MENU
// =====================================

const startupMenu = document.getElementById('startup-menu');
const menuPlayButton = document.getElementById('menu-play');
const menuStatus = document.getElementById('menu-status');
const settingsPanel = document.getElementById('menu-settings-panel');

function setStartupStatus(message, canPlay = false) {
  if (menuStatus) menuStatus.textContent = message;
  if (menuPlayButton) menuPlayButton.disabled = !canPlay;
}

function isGameStarted() {
  return !startupMenu || startupMenu.classList.contains('menu-hidden');
}

menuPlayButton?.addEventListener('click', () => {
  if (!mapReady) {
    setStartupStatus(mapError ? 'WORLD FAILED TO LOAD — REFRESH TO RETRY' : 'LOADING SANDBOX…');
    return;
  }
  openMapSelector(); // choosing a map starts the game
});

function enterGame() {
  // Orientation locking is only permitted by some browsers after a user gesture.
  try {
    const lockPromise = screen.orientation?.lock?.('landscape');
    if (lockPromise?.catch) lockPromise.catch(() => {});
  } catch (error) { /* Optional browser feature; use the rotate prompt instead. */ }
  document.body.classList.add('game-active');
  startupMenu?.classList.add('menu-hidden');
  document.getElementById('addons-open')?.blur();
  keys.clear();
}

document.getElementById('rotate-continue')?.addEventListener('click', () => {
  document.getElementById('rotate-overlay')?.remove();
});

// The addon manager owns the menu button directly; do not forward-click it here.
// This avoids opening the addon browser and launching its search twice.

// Supabase Realtime multiplayer rooms.
const multiplayerPanel = document.getElementById('menu-multiplayer-panel');
const multiplayerStatus = document.getElementById('mp-status');
const multiplayerViews = {
  public: document.getElementById('mp-public-view'),
  private: document.getElementById('mp-private-view'),
  lan: document.getElementById('mp-lan-view')
};
const remoteAvatarMeshes = new Map();

function setMultiplayerMode(mode) {
  for (const [key, view] of Object.entries(multiplayerViews)) if (view) view.hidden = key !== mode;
  document.querySelectorAll('[data-mp-mode]').forEach(tab => tab.classList.toggle('active', tab.dataset.mpMode === mode));
  if (multiplayerStatus && mode === 'lan') {
    multiplayerStatus.textContent = 'LAN auto-discovery is not available in ordinary mobile browsers. Room-code joining works over the internet.';
  } else if (multiplayerStatus && mode === 'public') {
    multiplayerStatus.textContent = 'Public server directory is the next step. Private room-code multiplayer is available now.';
  } else if (multiplayerStatus && mode === 'private') {
    multiplayerStatus.textContent = multiplayer?.state === 'connected'
      ? 'Connected to room ' + multiplayer.roomCode + '. Share the code with friends.'
      : 'Create a room or enter a friend’s code. Anyone worldwide can join with the code.';
  }
}

document.getElementById('menu-multiplayer')?.addEventListener('click', () => {
  if (settingsPanel) settingsPanel.hidden = true;
  if (multiplayerPanel) multiplayerPanel.hidden = false;
  setMultiplayerMode('public');
});
document.getElementById('menu-multiplayer-close')?.addEventListener('click', () => {
  if (multiplayerPanel) multiplayerPanel.hidden = true;
});
document.querySelectorAll('[data-mp-mode]').forEach(tab => tab.addEventListener('click', () => setMultiplayerMode(tab.dataset.mpMode)));

document.getElementById('mp-room-code')?.addEventListener('input', event => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
});

async function connectPrivateRoom(createNew) {
  if (multiplayerStatus) multiplayerStatus.textContent = 'CONNECTING TO GLOBAL MULTIPLAYER…';
  const createButton = document.getElementById('mp-create-private');
  const joinButton = document.getElementById('mp-join-private');
  if (createButton) createButton.disabled = true;
  if (joinButton) joinButton.disabled = true;
  try {
    const name = 'Player-' + Math.floor(100 + Math.random() * 900);
    const mp = await getMultiplayer();
    attachMultiplayerListener(mp);
    let code;
    if (createNew) {
      code = await mp.createPrivateRoom(name);
      const codeInput = document.getElementById('mp-room-code');
      if (codeInput) codeInput.value = code;
    } else {
      code = document.getElementById('mp-room-code')?.value || '';
      await mp.joinPrivateRoom(code, name);
    }
    if (multiplayerStatus) multiplayerStatus.textContent = 'CONNECTED! ROOM CODE: ' + code + ' — SHARE THIS CODE WITH FRIENDS.';
    if (mapReady) {
      enterGame();
      if (multiplayerPanel) multiplayerPanel.hidden = true;
      keys.clear();
    } else if (multiplayerStatus) {
      multiplayerStatus.textContent += ' The world is still loading; press PLAY when it is ready.';
    }
  } catch (error) {
    console.error('Multiplayer connection failed:', error);
    if (multiplayerStatus) multiplayerStatus.textContent = error?.message || 'Could not connect. Check your internet connection.';
  } finally {
    if (createButton) createButton.disabled = false;
    if (joinButton) joinButton.disabled = false;
  }
}

document.getElementById('mp-create-private')?.addEventListener('click', () => connectPrivateRoom(true));
document.getElementById('mp-join-private')?.addEventListener('click', () => connectPrivateRoom(false));
document.getElementById('mp-refresh-public')?.addEventListener('click', () => {
  if (multiplayerStatus) multiplayerStatus.textContent = 'Public server browser is not enabled yet. Private room codes are working first.';
});
document.getElementById('mp-scan-lan')?.addEventListener('click', () => {
  if (multiplayerStatus) multiplayerStatus.textContent = 'Automatic LAN scanning needs a local discovery service; use a private room code for now.';
});

let multiplayerListenerAttached = false;

function attachMultiplayerListener(mp) {
  if (multiplayerListenerAttached) return;
  multiplayerListenerAttached = true;
  mp.onChange(snapshot => {
  if (snapshot.state === 'connected' && multiplayerStatus && multiplayerViews.private && !multiplayerViews.private.hidden) {
    multiplayerStatus.textContent = 'CONNECTED — ROOM ' + snapshot.roomCode + ' — ' + (snapshot.players.length + 1) + ' PLAYER(S).';
  }
  const activeIds = new Set(snapshot.players.map(peer => peer.id));
  for (const [id, mesh] of remoteAvatarMeshes) {
    if (!activeIds.has(id)) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      remoteAvatarMeshes.delete(id);
    }
  }
  });
}

function updateMultiplayer(dt) {
  if (isGameStarted() && mapReady && !isDead && multiplayer?.state === 'connected') {
    multiplayer.updatePlayer(player.position, yaw);
  }
  for (const peer of (multiplayer?.players || [])) {
    let avatar = remoteAvatarMeshes.get(peer.id);
    if (!avatar) {
      avatar = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.32, 0.85, 4, 8),
        new THREE.MeshStandardMaterial({ color: 0x79b9e8, roughness: 0.8 })
      );
      avatar.castShadow = true;
      avatar.userData.targetPosition = new THREE.Vector3(peer.x, peer.y + 0.95, peer.z);
      scene.add(avatar);
      remoteAvatarMeshes.set(peer.id, avatar);
    }
    avatar.userData.targetPosition.set(peer.x, peer.y + 0.95, peer.z);
    avatar.position.lerp(avatar.userData.targetPosition, Math.min(1, dt * 12));
    avatar.rotation.y = peer.yaw;
  }
}

document.getElementById('menu-settings')?.addEventListener('click', () => {
  if (settingsPanel) settingsPanel.hidden = false;
});

document.getElementById('menu-settings-close')?.addEventListener('click', () => {
  if (settingsPanel) settingsPanel.hidden = true;
});

// Only Sandbox is playable at present; future modes stay visibly marked as coming soon.
const gameModeSelect = document.getElementById('menu-game-mode');
gameModeSelect?.addEventListener('change', () => {
  gameModeSelect.value = 'sandbox';
  const modeStatus = document.getElementById('menu-mode-status');
  if (modeStatus) modeStatus.textContent = 'Sandbox is currently the playable game mode. More modes will be added later.';
});

// Create a shareable problem report locally; never upload player data silently.
document.getElementById('menu-copy-report')?.addEventListener('click', async () => {
  const type = document.getElementById('menu-problem-type')?.value || 'Other';
  const description = document.getElementById('menu-problem-description')?.value.trim() || '';
  const status = document.getElementById('menu-report-status');
  if (!description) {
    if (status) status.textContent = 'Please describe the problem before copying the report.';
    document.getElementById('menu-problem-description')?.focus();
    return;
  }
  const report = [
    'GMod Mini Browser Edition — Player Problem Report',
    'Type: ' + type,
    'Date: ' + new Date().toISOString(),
    'Browser: ' + navigator.userAgent,
    'Game mode: Sandbox',
    '',
    'Description:',
    description
  ].join('\\n');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(report);
    } else {
      const helper = document.createElement('textarea');
      helper.value = report;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      const copied = document.execCommand('copy');
      helper.remove();
      if (!copied) throw new Error('Clipboard unavailable');
    }
    if (status) status.textContent = 'REPORT COPIED. Paste it into a GitHub issue or send it to the developer.';
  } catch (error) {
    if (status) status.textContent = 'Could not copy automatically. Please select and copy your report manually.';
  }
});

document.getElementById('menu-quit')?.addEventListener('click', () => {
  const status = menuStatus;
  window.close();
  if (status) status.textContent = 'TO LEAVE THE GAME, CLOSE THIS BROWSER TAB.';
});

setStartupStatus('LOADING SANDBOX…');


// =====================================
// ANIMATION SYSTEM
// =====================================

let characterMixer = null;
let characterActions = {};
let currentCharacterAction = null;
let landingPlaying = false;
let gunHold = null; // gravity gun placement in the right hand, for shared animations

function triggerPlayerDeath() {
  if (isDead) return;
  isDead = true;
  flyMode = false;
  flyAscend = false;
  verticalVelocity = 0;
  moveX = 0;
  moveY = 0;
  touchSprinting = false;
  landingPlaying = false;
  keys.clear();
  startPlayerRagdoll();
  if (!ragdoll && characterActions.death) playCharacterAnimation('death');
  console.info('Player died — physics ragdoll started.');
}

function findAnimation(clips, keywords, exclude = []) {
  return clips.find((clip) => {
    const name = clip.name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    return (
      keywords.some((keyword) => name.includes(keyword)) &&
      !exclude.some((keyword) => name.includes(keyword))
    );
  });
}


function playCharacterAnimation(name, playbackRate = 1) {
  const nextAction = characterActions[name] || null;

  if (!nextAction) return;

  // Keep the active clip's playback rate in sync with the requested movement.
  if (nextAction === currentCharacterAction) {
    nextAction.setEffectiveTimeScale(playbackRate);
    return;
  }

  const previousAction = currentCharacterAction;
  currentCharacterAction = nextAction;

  nextAction.reset();
  nextAction.setEffectiveTimeScale(playbackRate);
  nextAction.setEffectiveWeight(1);
  nextAction.play();

  // Shorter blends make jump/landing responses feel immediate; locomotion
  // transitions stay slightly softer to avoid snapping between poses.
  const blendDuration =
    /jump|land/i.test(name) ? 0.14 : 0.18;

  if (previousAction) {
    previousAction.crossFadeTo(nextAction, blendDuration, false);
  }
}

// =====================================
// LOAD CHARACTER
// =====================================

const gltfLoader = new GLTFLoader();

// Fit a weapon model to a predictable world-space size while keeping
// its original model orientation and proportions.
function prepareWeaponModel(model, targetLength) {
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(longest) || longest <= 0.0001) {
    throw new Error('Gravity Gun model has no measurable geometry.');
  }
  model.scale.multiplyScalar(targetLength / longest);
  model.updateMatrixWorld(true);
  const fittedBounds = new THREE.Box3().setFromObject(model);
  const center = fittedBounds.getCenter(new THREE.Vector3());
  model.position.sub(center);
  model.traverse((part) => {
    if (part.isMesh) {
      part.frustumCulled = false;
      part.castShadow = true;
    }
  });
}

// Measures, in the two-handed idle pose, where the gun must sit relative to the
// right hand so that it points forward. It then follows the hand in every clip.
function measureGunHold(gunIdleClip) {
  const bones = {};
  characterBody.traverse((object) => {
    const slot = object.isBone && canonicalBoneName(object.userData?.name || object.name);
    if (slot && !bones[slot]) bones[slot] = object;
  });
  const hand = bones.R_hand;
  if (!hand || !bones.L_thigh || !bones.R_thigh) return;

  const action = characterMixer.clipAction(gunIdleClip);
  characterMixer.stopAllAction();
  action.play();
  characterMixer.update(0);
  characterBody.updateWorldMatrix(true, true);
  const at = (bone) => bone.getWorldPosition(new THREE.Vector3());

  const forward = at(bones.L_thigh).sub(at(bones.R_thigh))
    .cross(new THREE.Vector3(0, 1, 0)).normalize();
  const palm = bones.R_finger2_0 ? at(hand).lerp(at(bones.R_finger2_0), 0.7) : at(hand);
  // Gun model: barrel +X, up +Y, rear grip at GRIP.
  const GRIP = new THREE.Vector3(-0.31, -0.09, 0);
  const up = new THREE.Vector3(0, 1, 0);
  const rotation = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(forward, up, new THREE.Vector3().crossVectors(forward, up))
  );
  const position = palm.sub(GRIP.applyQuaternion(rotation));
  const world = new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(1, 1, 1));
  gunHold = new THREE.Matrix4().copy(hand.matrixWorld).invert().multiply(world);
  rightHandBone = hand;
  action.stop();
}

function attachThirdPersonGunToHand() {
  if (!thirdPersonGun) return;

  // Prefer the animated right-hand bone. If this GLB uses an unexpected bone
  // name, keep the weapon visible by attaching it to the character holder.
  const attachment = rightHandBone || characterBody;
  if (!attachment) return;

  thirdPersonGun.removeFromParent();
  attachment.add(thirdPersonGun);

  if (gunHold) {
    gunHold.decompose(thirdPersonGun.position, thirdPersonGun.quaternion, thirdPersonGun.scale);
    thirdPersonGun.visible = activeWeapon === 'physgun' && cameraMode === 'third';
    return;
  }

  if (rightHandBone) {
    // Cancel the character GLB's inherited scale on the hand-bone path.
    const inverseCharacterScale = 1 / Math.max(characterModelScale, 0.0001);
    thirdPersonGun.scale.setScalar(inverseCharacterScale);
    // The IK idle places the right hand directly on the weapon grip.
    thirdPersonGun.position.set(0, 0, 0);
  } else {
    // Root fallback: place the weapon near the character's right hand.
    thirdPersonGun.scale.setScalar(1);
    thirdPersonGun.position.set(0.28, 1.08, -0.10);
    console.warn('Physgun using character-root fallback; right-hand bone was not found.');
  }

  // Align the barrel with the forward direction after correcting the model axis.
  // Rotate the world model from its upright export axis into the two-hand hold.
  thirdPersonGun.rotation.set(Math.PI / 2, 0, 0);
  thirdPersonGun.visible = activeWeapon === 'physgun' && cameraMode === 'third';
}

// Restored Gravity Gun glow from the separate Glow Lab preview.
// Energy materials and two compact lights are attached directly to the gun.
// No sphere meshes, rings, sprites, or scene-level glow objects are created.
// Original pre-Thirteen Gravity Gun glow implementation.
// Subtle blue emissive tint with one small light attached to each view model.

function addGravityGunGlow(gun) {
  if (!gun) return;

  gun.traverse((part) => {
    if (!part.isMesh || !part.material) return;

    const addEmissive = (material) => {
      if (!material) return material;
      const glowingMaterial = material.clone();
      if (glowingMaterial.emissive) {
        glowingMaterial.emissive.set(0x168cff);
        glowingMaterial.emissiveIntensity = 0.32;
      }
      return glowingMaterial;
    };

    part.material = Array.isArray(part.material)
      ? part.material.map(addEmissive)
      : addEmissive(part.material);
  });

  const glow = new THREE.PointLight(0x35aaff, 0.8, 1.65, 2);
  glow.position.set(0, 0.025, 0.12);
  gun.add(glow);
  weaponGlows.push(glow);
}

function loadGravityGunModels() {
  const loader = new GLTFLoader();

  loader.load('./public/models/v_superphyscannon.glb', (gltf) => {
    try {
      firstPersonGun = new THREE.Group();
      firstPersonGun.name = 'physgunFirstPerson';
      prepareWeaponModel(gltf.scene, 1.10);
      firstPersonGun.add(gltf.scene);
      firstPersonGun.position.set(0.40, -0.36, -0.72);
      // Correct the barrel direction toward camera forward (-Z).
      firstPersonGun.rotation.set(0, Math.PI / 2, 0);
      firstPersonGun.visible = activeWeapon === 'physgun' && cameraMode === 'first';
      camera.add(firstPersonGun);

      addGravityGunGlow(firstPersonGun);
      weaponLoaded = true;
      console.info('GMod Physics Gun first-person model loaded.');
    } catch (error) {
      console.error('Could not prepare first-person Gravity Gun:', error);
    }
  }, undefined, (error) => {
    console.error('Could not load first-person Gravity Gun:', error);
  });

  loader.load('./public/models/w_superphysics.glb', (gltf) => {
    try {
      thirdPersonGun = new THREE.Group();
      thirdPersonGun.name = 'physgunThirdPerson';
      prepareWeaponModel(gltf.scene, 0.82);
      thirdPersonGun.add(gltf.scene);
      addGravityGunGlow(thirdPersonGun);
      attachThirdPersonGunToHand();
      weaponLoaded = true;
      console.info('GMod Physics Gun third-person model loaded.');
    } catch (error) {
      console.error('Could not prepare third-person Gravity Gun:', error);
    }
  }, undefined, (error) => {
    console.error('Could not load third-person Gravity Gun:', error);
  });
}

function animateGravityGun(dt) {
  weaponTime += dt;
  weaponEquipProgress = Math.min(1, weaponEquipProgress + dt * 2.8);
  const equipEase = weaponEquipProgress * weaponEquipProgress * (3 - 2 * weaponEquipProgress);
  const bob = Math.sin(weaponTime * 2.4) * 0.009;

  if (firstPersonGun) {
    firstPersonGun.visible = activeWeapon === 'physgun' && cameraMode === 'first';
    firstPersonGun.position.set(
      0.40 + Math.sin(weaponTime * 1.7) * 0.006,
      -0.36 - (1 - equipEase) * 0.72 + bob,
      -0.72
    );
    firstPersonGun.rotation.set(
      Math.sin(weaponTime * 2.1) * 0.012,
      Math.PI / 2 + Math.sin(weaponTime * 1.4) * 0.014,
      Math.sin(weaponTime * 1.8) * 0.009
    );
  }

  if (thirdPersonGun) {
    thirdPersonGun.visible = activeWeapon === 'physgun' && cameraMode === 'third' && !ragdoll;
    // Subtle idle sway follows the hand bone and its character animation.
    if (!gunHold) thirdPersonGun.rotation.z = Math.PI * 0 + Math.sin(weaponTime * 2.0) * 0.012;
  }

  // Original gentle blue pulse, active only on the visible Gravity Gun.
  for (const glow of weaponGlows) {
    const enabled = activeWeapon === 'physgun' && glow.parent && glow.parent.visible;
    glow.visible = enabled;
    glow.intensity = enabled
      ? 0.58 + (Math.sin(weaponTime * 3.2) + 1) * 0.18
      : 0;
  }
}

loadGravityGunModels();

getSelectedPlayerModelUrl().then((selectedModelUrl) => gltfLoader.load(
  selectedModelUrl,

  (gltf) => {
    try {
      const result = integrateCharacter(
        player,
        gltf.scene,
        [placeholder],
        1.8,
        characterTurn
      );

      characterBody = result.holder;
      characterModelScale = result.scale;
      loadRagdollRig(selectedModelUrl, gltf.scene).catch((error) => console.warn('No jointed ragdoll:', error));
      // Match common Mixamo, ValveBiped, and abbreviated right-hand names.
      rightHandBone = null;
      gltf.scene.traverse((object) => {
        if (rightHandBone) return;
        const name = (object.name || '').toLowerCase();
        const normalized = name.replace(/[^a-z0-9]/g, '');
        const isRightHand =
          normalized.includes('righthand') ||
          normalized.includes('handright') ||
          normalized.includes('bip01rhand') ||
          normalized.endsWith('handr') ||
          normalized.includes('hand_r');
        if (isRightHand) rightHandBone = object;
      });

      if (rightHandBone) {
        attachThirdPersonGunToHand();
        console.info('Gravity Gun attached to right hand bone:', rightHandBone.name);
      } else {
        // The fallback keeps the third-person weapon visible with custom rig names.
        attachThirdPersonGunToHand();
      }

      result.holder.traverse((object) => {
        if (object.isMesh) {
          object.castShadow = true;
          object.receiveShadow = true;
        }
      });

      characterMixer = new THREE.AnimationMixer(gltf.scene);

      const clips = gltf.animations || [];

      // Find animations by their names.
      const walkClip = findAnimation(clips, ['walk']);
      const runClip = findAnimation(clips, ['run']);

      const jumpClip = findAnimation(
        clips,
        ['jumpc'],
        ['land']
      );

      const idleClip = findAnimation(
        clips,
        ['idle', 'stand']
      );

      const landClip = findAnimation(
        clips,
        ['land', 'landing']
      );
      const deathClip = findAnimation(clips, ['death']);

      // Create animation actions.
      if (walkClip) {
        characterActions.walk =
          characterMixer.clipAction(walkClip);
      }

      if (runClip) {
        characterActions.run =
          characterMixer.clipAction(runClip);
      }

      if (jumpClip) {
        characterActions.jump =
          characterMixer.clipAction(jumpClip);
      }

      if (idleClip) {
        characterActions.idle =
          characterMixer.clipAction(idleClip);
      }

      if (landClip) {
        characterActions.land =
          characterMixer.clipAction(landClip);

        characterActions.land.setLoop(
          THREE.LoopOnce,
          1
        );

        characterActions.land.clampWhenFinished = true;
      }

      if (deathClip) {
        characterActions.death = characterMixer.clipAction(deathClip);
        characterActions.death.setLoop(THREE.LoopOnce, 1);
        characterActions.death.clampWhenFinished = true;
      }

      // Every humanoid model uses the shared Male 07 set; its own clips are the
      // fallback for skeletons that cannot be retargeted.
      retargetSharedAnimations(gltf.scene).then((shared) => {
        if (!shared || !characterMixer) return useGravgunIdle();
        characterMixer.stopAllAction();
        currentCharacterAction = null;
        landingPlaying = false;
        for (const [name, clip] of Object.entries(shared)) {
          characterActions[name] = characterMixer.clipAction(clip);
        }
        for (const name of ['land', 'gunLand']) {
          characterActions[name].setLoop(THREE.LoopOnce, 1);
          characterActions[name].clampWhenFinished = true;
        }
        measureGunHold(shared.gunIdle);
        attachThirdPersonGunToHand();
        playCharacterAnimation('idle');
        console.info('Shared Source animations applied.');
      }).catch((error) => {
        console.warn('Shared Source animations unavailable:', error);
        useGravgunIdle();
      });

      function useGravgunIdle() {
      // Load the separate Half-Life 2 Gravity Gun idle pose.
      // Existing GLB idle remains as a fallback if the SMD cannot be matched.
      loadGravgunIdleAnimation(gltf.scene).then((gravgunIdleClip) => {
        if (!gravgunIdleClip || !characterMixer) return;
        // Only used while the gravity gun is out; `idle` stays the model's own.
        const gravgunIdleAction = characterMixer.clipAction(gravgunIdleClip);
        gravgunIdleAction.setLoop(THREE.LoopRepeat, Infinity);
        characterActions.gunIdle = gravgunIdleAction;

        console.info('Gravity Gun idle animation is ready and assigned.');
      }).catch(() => {}); // already warned; e.g. a model with no skeleton
      }

      // Normal animations loop continuously.
      for (const [name, action] of Object.entries(characterActions)) {
        if (name !== 'land' && name !== 'death') {
          action.setLoop(THREE.LoopRepeat, Infinity);
        }
      }

      if (isDead && characterActions.death) playCharacterAnimation('death');

      // Landing animation completion.
      characterMixer.addEventListener('finished', (event) => {
        if (event.action === characterActions.land || event.action === characterActions.gunLand) {
          landingPlaying = false;
        }
      });

      console.info(
        'Character loaded:',
        clips.map((clip) => clip.name)
      );

      console.info(
        'Available animations:',
        Object.keys(characterActions)
      );

    } catch (error) {
      console.error('Character setup failed:', error);
    }
  },

  (progress) => {
    if (progress.total > 0) {
      console.info(
        'Character loading:',
        Math.round(progress.loaded / progress.total * 100) + '%'
      );
    }
  },

  (error) => {
    console.error('Could not load character:', error);
  }
)).catch((error) => {
  console.error('Could not resolve selected player model:', error);
});

// =====================================
// LOAD FLATGRASS MAP
// =====================================


function spawnPhysgunProp() {
  if (!ragdollWorld || isDead) return;
  camera.updateMatrixWorld(true);
  camera.getWorldDirection(physgunDirection);
  const position = camera.position.clone().addScaledVector(physgunDirection, 5.5);
  position.y = Math.max(position.y, 0.8);
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.72, 0.72, 0.72),
    new THREE.MeshStandardMaterial({ color: 0x8c969f, roughness: 0.82, metalness: 0.08 })
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.position.copy(position);
  scene.add(mesh);
  const body = ragdollWorld.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setCanSleep(false)
      .setLinearDamping(0.08)
      .setAngularDamping(0.18)
  );
  const collider = RAPIER.ColliderDesc.cuboid(0.36, 0.36, 0.36)
    .setDensity(1.2).setFriction(0.75).setRestitution(0.08);
  ragdollWorld.createCollider(collider, body);
  physgunProps.push({ mesh, body, frozen: false });
  console.info('Spawned physics prop. Total:', physgunProps.length);
}

function findPhysgunTarget() {
  if (!ragdollWorld || isDead) return null;
  camera.updateMatrixWorld(true);
  physgunRaycaster.setFromCamera(physgunNdc, camera);
  physgunRaycaster.far = 32;
  const hits = physgunRaycaster.intersectObjects(
    physgunProps.map((prop) => prop.mesh), true
  );
  if (!hits.length) return null;
  let object = hits[0].object;
  while (object && !physgunProps.some((prop) => prop.mesh === object)) object = object.parent;
  return physgunProps.find((prop) => prop.mesh === object) || null;
}

function beginPhysgunHold() {
  if (isDead || activeWeapon !== 'physgun') return;
  physgunPrimary = true;
  if (!heldPhysgunProp) {
    heldPhysgunProp = findPhysgunTarget();
    if (heldPhysgunProp?.frozen) {
      heldPhysgunProp.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      heldPhysgunProp.frozen = false;
    }
    heldPhysgunProp?.body.wakeUp();
  }
  if (!heldPhysgunProp && !heldNpc) {
    heldNpc = aimNpc(camera.getWorldDirection(new THREE.Vector3()));
    if (heldNpc) {
      heldNpc.held = true;
      physgunHoldDistance = THREE.MathUtils.clamp(camera.position.distanceTo(heldNpc.group.position.clone().setY(heldNpc.group.position.y + 0.9)), 2, 20);
    }
  }
}

function releaseNpc() {
  if (heldNpc) heldNpc.held = false;
  heldNpc = null;
}

function endPhysgunHold() {
  physgunPrimary = false;
  heldPhysgunProp = null;
  releaseNpc();
}

function freezeHeldPhysgunProp() {
  if (!heldPhysgunProp) return;
  heldPhysgunProp.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  heldPhysgunProp.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  heldPhysgunProp.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
  heldPhysgunProp.frozen = true;
  heldPhysgunProp = null;
  physgunPrimary = false;
}

function unfreezeAimedPhysgunProp() {
  const prop = findPhysgunTarget();
  if (!prop || !prop.frozen) return;
  prop.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
  prop.frozen = false;
  prop.body.wakeUp();
}


function rotateHeldPhysgunProp(deltaX, deltaY) {
  if (!heldPhysgunProp) return;
  const q = heldPhysgunProp.body.rotation();
  const rotation = new THREE.Quaternion(q.x, q.y, q.z, q.w);
  const euler = new THREE.Euler().setFromQuaternion(rotation, 'YXZ');
  euler.y -= deltaX * 0.006;
  euler.x -= deltaY * 0.006;
  rotation.setFromEuler(euler);
  heldPhysgunProp.body.setRotation({
    x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w
  }, true);
}

function updatePhysgun(dt) {
  camera.updateMatrixWorld(true);
  camera.getWorldDirection(physgunDirection);
  if (physgunPrimary && !heldPhysgunProp && !heldNpc) beginPhysgunHold();
  if (heldNpc && (isDead || !physgunPrimary)) releaseNpc();
  heldNpc?.holdAt.copy(camera.position).addScaledVector(physgunDirection, physgunHoldDistance);

  if (heldPhysgunProp) {
    const body = heldPhysgunProp.body;
    const p = body.translation();
    const v = body.linvel();
    const desired = camera.position.clone().addScaledVector(physgunDirection, physgunHoldDistance);
    const gain = 9.0;
    body.setLinvel({
      x: (desired.x - p.x) * gain - v.x * 1.65,
      y: (desired.y - p.y) * gain - v.y * 1.65,
      z: (desired.z - p.z) * gain - v.z * 1.65
    }, true);
    const av = body.angvel();
    body.setAngvel({ x: av.x * 0.92, y: av.y * 0.92, z: av.z * 0.92 }, true);
  }

  // Show the energy beam whenever the trigger is held; a prop is optional.
  const active = activeWeapon === 'physgun' && physgunPrimary;
  physgunBeamGroup.visible = active;
  physgunImpact.visible = active;
  if (!active) return;

  camera.matrixWorld.extractBasis(physgunRight, physgunUp, physgunDirection);
  camera.getWorldDirection(physgunDirection);
  if (cameraMode === 'first' && firstPersonGun) {
    firstPersonGun.getWorldPosition(physgunOrigin);
    physgunOrigin.addScaledVector(physgunDirection, 0.22);
  } else if (thirdPersonGun) {
    thirdPersonGun.getWorldPosition(physgunOrigin);
    physgunOrigin.addScaledVector(physgunDirection, 0.18);
  } else {
    physgunOrigin.copy(camera.position)
      .addScaledVector(physgunDirection, 0.45)
      .addScaledVector(physgunRight, 0.18)
      .addScaledVector(physgunUp, -0.12);
  }
  if (heldPhysgunProp) {
    const p = heldPhysgunProp.body.translation();
    physgunEnd.set(p.x, p.y, p.z);
  } else {
    // No prop targeted: still show the blue beam projecting forward from the gun.
    physgunEnd.copy(physgunOrigin).addScaledVector(physgunDirection, 8);
  }
  physgunBeamDirection.subVectors(physgunEnd, physgunOrigin);
  const beamLength = Math.max(0.001, physgunBeamDirection.length());
  physgunBeamDirection.normalize();
  const beamMidpoint = physgunOrigin.clone().add(physgunEnd).multiplyScalar(0.5);
  const beamPulse = 0.92 + Math.sin(weaponTime * 15) * 0.08;
  for (let i = 0; i < physgunBeamMeshes.length; i++) {
    const part = physgunBeamMeshes[i];
    part.position.copy(beamMidpoint);
    part.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), physgunBeamDirection);
    part.scale.y = beamLength;
    part.scale.x = i === 0 ? 1.0 + Math.sin(weaponTime * 11) * 0.08 : beamPulse;
    part.scale.z = part.scale.x;
    part.material.opacity = i === 0 ? 0.14 + Math.sin(weaponTime * 10) * 0.035 : (i === 1 ? 0.38 + Math.sin(weaponTime * 13) * 0.06 : 0.92 + Math.sin(weaponTime * 17) * 0.06);
  }
  physgunImpact.position.copy(physgunEnd);
  physgunImpact.scale.setScalar(0.9 + Math.sin(weaponTime * 12) * 0.12);
  physgunImpactLight.intensity = 1.4 + Math.sin(weaponTime * 10) * 0.3;
}

document.getElementById('spawn')?.addEventListener('click', spawnPhysgunProp);
 
// =====================================
 // SANDBOX SPAWN MENU
 // =====================================
 const spawnMenu=document.getElementById('spawn-menu');
 const spawnItems=document.getElementById('spawn-items');
 const spawnSearch=document.getElementById('spawn-search');
 const spawnStatus=document.getElementById('spawn-status');
 const spawnCategories=[...document.querySelectorAll('[data-spawn-category]')];
 const spawnAddonTools=document.getElementById('spawn-addon-tools');
 const spawnNpcAi=document.getElementById('spawn-npc-ai');
 const spawnAddonRefresh=document.getElementById('spawn-addon-refresh');
 const addonNpcActors=[];
 let addonNpcItems=[];
 let installedAddonWeapons=[];
 let installedAddonEntities=[];
 let installedAddonProps=[];
 let installedAddonMaps=[];
 // One copy of each used addon stays in memory, so models, materials and textures load once.
 const addonCache=new Map();
 let contentIds=[],contentFiles=null;
 async function readContentFiles(){
   contentFiles||=Promise.all(contentIds.map(id=>getAddon(id))).then(records=>records.flatMap(record=>(record?.files||[]).map(file=>({...file,addonId:record.id}))));
   return contentFiles;
 }
 function cachedAddon(id){
   if(!addonCache.has(id))addonCache.set(id,(async()=>{
     const record=await getAddon(id);
     if(!record){addonCache.delete(id);return record;}
     // Imported game content (VPK) stands behind every addon; the addon's own files win.
     const base=(await readContentFiles()).filter(file=>file.addonId!==id);
     return base.length?{...record,files:[...base,...record.files],fileMap:null}:record;
   })().catch(error=>{addonCache.delete(id);throw error;}));
   const result=addonCache.get(id);
   // Keep the four most recent in memory; phones run out otherwise.
   addonCache.delete(id);addonCache.set(id,result);
   while(addonCache.size>4)addonCache.delete(addonCache.keys().next().value);
   return result;
 }
 const addonNpcLoader=new GLTFLoader();
 async function readInstalledNpcModels(){
     const found=[],weapons=[],entities=[],props=[],maps=[],bases=[];
     let problems=0;
     const failed=await forEachAddon(async addon=>{
       if(addon.base){bases.push(addon.id);return;}
       const files=addon.files||[],addonName=addon.name||'Installed addon';
       const manifest=await manifestOf(addon);
       problems+=manifest.missing.length+manifest.unsupported.length;
       const glbs=files.filter(file=>/\.(glb|gltf)$/i.test(file.path||'')&&!/(^|\/)(models\/weapons|maps)\//i.test(file.path));
       const covered=new Set();
       for(const model of manifest.models){
         if(model.role==='animation')continue;
         const stem=model.path.replace(/\.mdl$/i,'').toLowerCase();covered.add(stem);
         const base={name:model.name,icon:'🧩',color:0x62ff91,addonId:addon.id,addonName,filePath:model.path,role:model.role};
         const gaps=model.missing.length?' · '+model.missing.length+' file(s) missing':'';
         if(!model.loadable){
           const fallback=glbs.find(entry=>entry.path.replace(/\.(glb|gltf)$/i,'').toLowerCase()===stem);
           if(fallback)found.push({...base,desc:addonName+' · MDL incomplete · GLB copy',kind:'addon-npc',filePath:fallback.path,sourceMdlPath:model.path});
           continue;
         }
         if(model.role==='npc'||model.role==='player')found.push({...base,desc:addonName+' · Source '+(model.role==='player'?'player model':'NPC')+gaps,kind:'addon-source-model'});
         else props.push({...base,desc:addonName+(model.role==='weapon'?' · weapon model only, no behaviour':' · Source prop')+(model.physics?' · has .phy':'')+gaps,kind:'addon-prop'});
       }
       for(const file of glbs){
         const path=file.path||'';
         if(covered.has(path.replace(/\.(glb|gltf)$/i,'').toLowerCase()))continue;
         found.push({name:path.split('/').pop().replace(/\.(glb|gltf)$/i,''),desc:addonName+' · GLB model',icon:'🧩',kind:'addon-npc',color:0x62ff91,addonId:addon.id,filePath:path,addonName});
       }
       for(const map of manifest.maps)maps.push({name:map.name,addonId:addon.id,addonName,path:map.path});
       for(const [className,info] of Object.entries(spawnableEntities(files))){
         entities.push({name:info.name,desc:(addon.name||'Installed addon')+' · Lua entity',icon:'📦',kind:'addon-entity',color:0x6fbf73,addonId:addon.id,weaponName:className,addonName:addon.name,weaponPath:info.path});
       }
       for(const file of files){
         // lua/weapons/name.lua or lua/weapons/name/{init,shared}.lua; tool-gun tools are not weapons.
         const match=String(file.path||'').match(/^(.*?lua\/weapons\/)([^/]+?)(\.lua$|\/(?:init|shared)\.lua$)/i);
         if(!match||match[2].toLowerCase()==='gmod_tool')continue;
         const weaponName=match[2],weaponPath=match[1]+weaponName+(match[3].toLowerCase()==='.lua'?'.lua':'');
         if(!weapons.some(item=>item.addonId===addon.id&&item.weaponName===weaponName))weapons.push({name:weaponName.replace(/^weapon_/i,'').replace(/[_-]/g,' '),desc:(addon.name||'Installed addon')+' · Lua weapon',icon:'🔫',kind:'addon-weapon',color:0xe0b45b,addonId:addon.id,weaponName,addonName:addon.name,weaponPath});
       }
     });
     addonNpcItems=found;installedAddonWeapons=weapons;installedAddonEntities=entities;installedAddonProps=props;installedAddonMaps=maps;
     if(bases.join()!==contentIds.join()){contentIds=bases;contentFiles=null;addonCache.clear();}
     renderAddonMapCards();
     return {npcs:found.length,weapons:weapons.length,entities:entities.length,props:props.length,maps:maps.length,problems,failed};
 }
 async function refreshAddonNpcItems(){
   if(spawnAddonRefresh){spawnAddonRefresh.disabled=true;spawnAddonRefresh.textContent='SCANNING…';}
   try{
     const counts=await readInstalledNpcModels();
     renderSpawnItems();
     setSpawnStatus('Scanned installed addons: '+counts.props+' prop/weapon model(s), '+counts.maps+' map(s), '+counts.npcs+' NPC/player model(s), '+counts.weapons+' detected weapon addon(s), '+counts.entities+' spawnable entity(ies).'+(counts.problems?' '+counts.problems+' missing or unsupported item(s): see ADDONS → INSTALLED.':'')+(counts.failed.length?' Could not read: '+counts.failed.join(', '):''));
   }catch(error){setSpawnStatus('Could not read installed addons: '+(error.message||error));}
   finally{if(spawnAddonRefresh){spawnAddonRefresh.disabled=false;spawnAddonRefresh.textContent='↻ REFRESH INSTALLED ADDONS';}}
 }
 const readAddonRecord=id=>cachedAddon(id);
 // Seconds since start, shared with the Lua sandbox.
let addonClock=0;
const SAVED_WEAPONS='gmm-addon-weapons-v1';
const loadingWeapons=new Set();
function savedWeapons(){try{return JSON.parse(localStorage.getItem(SAVED_WEAPONS))||[];}catch{return [];}}
function rememberWeapon(item,keep){
  const list=savedWeapons().filter(entry=>entry.addonId!==item.addonId||entry.weaponName!==item.weaponName);
  if(keep)list.push({addonId:item.addonId,weaponName:item.weaponName,weaponPath:item.weaponPath,name:item.name});
  try{localStorage.setItem(SAVED_WEAPONS,JSON.stringify(list));}catch{}
}
function renumberWeaponSlots(){
  weaponSlotButtons.forEach((button,index)=>{button.querySelector('.weapon-slot-number').textContent=String(index+1);});
}
// Each weapon gets its own Lua worker, view and slot; loading one never unloads another.
async function loadAddonWeapon(item,{restoring=false}={}){
  const id='addon:'+item.addonId+'::'+item.weaponName;
  const existing=addonWeapons.get(id);
  if(existing&&!existing.stripped){if(!restoring)selectWeapon(id);return;}
  if(loadingWeapons.has(id))return;
  loadingWeapons.add(id);
  let view=null,runtime=null;
  try{
    if(!restoring)setSpawnStatus('Starting '+item.name+'…');
    const addon=await readAddonRecord(item.addonId);
    if(!addon||addon.disabled){rememberWeapon(item,false);throw new Error('The addon is no longer installed or is unmounted.');}
    const [runtimeModule,viewModule]=await Promise.all([import('./lua-runtime.js?v=shaders-1'),import('./addon-weapon-view.js?v=shaders-1')]);
    const problems=new Set();
    view=new viewModule.AddonWeaponView({addon,scene,camera,onProblem:text=>{problems.add(text);setSpawnStatus(text);}});
    view.view.visible=false;
    runtime=await runtimeModule.loadLuaSWEP(addon,item.weaponPath,{now:addonClock,durations:metadata=>view.loadViewModel(metadata.viewModel)});
    if(existing)disposeAddonWeapon(existing);
    runtime.metadata.errors.forEach(text=>problems.add(text));
    const weapon={id,addonId:item.addonId,item,name:runtime.metadata.printName||item.name,runtime,addon,view,
      unit:viewModule.UNIT,input:{down1:false,press1:false,press2:false,pressR:false},busy:false,sinceTick:1,equipped:false,stripped:false,problems};
    addonWeapons.set(id,weapon);
    view.loadWorldModel(runtime.metadata.worldModel);
    const selector=document.getElementById('weapon-selector');
    const button=document.createElement('button');button.type='button';button.className='weapon-slot';
    button.dataset.equipWeapon=id;button.dataset.addonSlot=id;
    const part=(tag,className,text)=>{const el=document.createElement(tag);el.className=className;el.textContent=text;return el;};
    const info=part('span','weapon-slot-info','');
    info.append(part('strong','',weapon.name),part('small','','Addon weapon · '+(addon.name||'')));
    const icon=part('span','weapon-slot-icon','🔫');
    const picture=(addon.files||[]).find(file=>String(file.path).toLowerCase()==='materials/entities/'+String(item.weaponName).toLowerCase()+'.png');
    if(picture){
      const image=new Image(30,30),url=URL.createObjectURL(new Blob([picture.data],{type:'image/png'}));
      image.onload=()=>URL.revokeObjectURL(url);image.src=url;icon.replaceChildren(image);
    }
    button.append(part('span','weapon-slot-number',''),icon,info,part('span','weapon-slot-state','SELECT'));
    selector?.querySelector('.weapon-selector-slots')?.append(button);
    weaponSlotButtons.push(button);
    renumberWeaponSlots();
    button.addEventListener('click',()=>selectWeapon(id));
    rememberWeapon(item,true);
    if(restoring){
      applyLuaWeaponEvents(weapon,runtime.initial.events.filter(event=>event.type!=='sound'));
      runtime.invoke('Holster').then(events=>applyLuaWeaponEvents(weapon,events)).catch(()=>{});
      refreshWeaponSelector();
    }else{
      weapon.equipped=true;
      selectWeapon(id);
      setSpawnStatus(weapon.name+' equipped.'+(problems.size?' '+[...problems].join(' | '):''));
      applyLuaWeaponEvents(weapon,runtime.initial.events);
    }
  }catch(error){
    if(addonWeapons.get(id)?.runtime!==runtime||!runtime){view?.dispose();runtime?.dispose();}
    setSpawnStatus('LUA SWEP ERROR ('+item.name+'): '+(error?.message||String(error)));
  }finally{loadingWeapons.delete(id);}
}
// An entity class runs in its own Lua worker: a weapon record that is never held.
async function spawnAddonEntity(item){
  if(isDead)return;
  const id='entity:'+item.addonId+'::'+item.weaponName;
  if(loadingWeapons.has(id))return;
  loadingWeapons.add(id);
  let host=addonWeapons.get(id),view=null,runtime=null;
  try{
    if(!host){
      setSpawnStatus('Starting '+item.name+'…');
      const addon=await readAddonRecord(item.addonId);
      if(!addon||addon.disabled)throw new Error('The addon is no longer installed or is unmounted.');
      const [runtimeModule,viewModule]=await Promise.all([import('./lua-runtime.js?v=shaders-1'),import('./addon-weapon-view.js?v=shaders-1')]);
      view=new viewModule.AddonWeaponView({addon,scene,camera,onProblem:text=>setSpawnStatus(text)});
      view.standIn=true;
      runtime=await runtimeModule.loadLuaSWEP(addon,item.weaponPath,{now:addonClock});
      host={id,addonId:item.addonId,item,name:item.name,runtime,addon,view,unit:viewModule.UNIT,
        input:{down1:false,press1:false,press2:false,pressR:false},busy:false,sinceTick:1,equipped:false,stripped:true,problems:new Set()};
      addonWeapons.set(id,host);
      applyLuaWeaponEvents(host,runtime.initial.events);
    }
    // Two steps ahead of the player, at waist height.
    const ahead=camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(2).add(player.position);
    const result=await host.runtime.spawn([ahead.x/host.unit,-ahead.z/host.unit,player.position.y/host.unit+16]);
    host.view.syncEntities(result.ents||[]);
    setSpawnStatus('Spawned '+item.name+'. Walk into it to use it.');
    applyLuaWeaponEvents(host,result.events);
    recordSpawnUndo(item.name,()=>disposeAddonWeapon(host),'entity');
  }catch(error){
    if(!host){view?.dispose();runtime?.dispose();}
    setSpawnStatus('ENTITY ERROR ('+item.name+'): '+(error?.message||String(error)));
  }finally{loadingWeapons.delete(id);}
}
// Ammo and weapons that a pickup hands to the player.
function giveAddonAmmo(count,type){
  const matches=[...addonWeapons.values()].filter(weapon=>!weapon.stripped&&String(weapon.runtime.metadata.primaryAmmo).toLowerCase()===type.toLowerCase());
  for(const weapon of matches)weapon.give=(weapon.give||0)+count;
  if(!matches.length)setSpawnStatus('No held addon weapon uses '+type+' ammo.');
}
function giveAddonWeapon(host,className){
  const file=(host.addon.files||[]).find(entry=>{const path=String(entry.path).toLowerCase();return path==='lua/weapons/'+className+'.lua'||path.startsWith('lua/weapons/'+className+'/');});
  if(!file){setSpawnStatus(className+' is not inside this addon.');return;}
  const single=String(file.path).toLowerCase()==='lua/weapons/'+className+'.lua';
  loadAddonWeapon({addonId:host.addonId,weaponName:className,weaponPath:single?file.path:'lua/weapons/'+className,name:className.replace(/^weapon_/,'').replace(/[_-]/g,' ')});
}
function removeAddonSlot(id){
  const index=weaponSlotButtons.findIndex(entry=>entry.dataset.addonSlot===id);
  if(index>=0)weaponSlotButtons.splice(index,1)[0].remove();
  renumberWeaponSlots();
}
function disposeAddonWeapon(weapon){
  if(addonWeapons.get(weapon.id)!==weapon)return;
  if(activeWeapon===weapon.id)selectWeapon('physgun');
  weapon.runtime.dispose();
  weapon.view.dispose();
  removeAddonSlot(weapon.id);
  addonWeapons.delete(weapon.id);
  if(activeAddonSWEP===weapon)activeAddonSWEP=null;
  updateAmmoHud();
}
// Weapons loaded before a refresh come back into their slots.
async function restoreAddonWeapons(){
  await window.gmodAddonVFSReady;
  for(const item of savedWeapons())await loadAddonWeapon(item,{restoring:true});
}
window.addEventListener('gmod-addon-mounts-changed',({detail})=>{
  addonCache.clear();contentFiles=null;
  if(!detail?.mounted){
    for(const weapon of [...addonWeapons.values()])if(weapon.addonId===detail.id){rememberWeapon(weapon.item,false);disposeAddonWeapon(weapon);}
    for(let i=addonNpcActors.length-1;i>=0;i--)if(addonNpcActors[i].item.addonId===detail.id){scene.remove(addonNpcActors[i].model);addonNpcActors.splice(i,1);}
  }
  refreshAddonNpcItems();
});
function updateAmmoHud(){
  const hud=document.getElementById('ammo-hud');
  if(!hud)return;
  const result=activeAddonSWEP?.ammo;
  const visible=Boolean(result&&activeWeapon===activeAddonSWEP.id&&(result.clip>=0||result.reserve>0));
  if(visible){
    document.getElementById('ammo-clip').textContent=result.clip>=0?result.clip:result.reserve;
    document.getElementById('ammo-reserve').textContent=result.clip>=0?result.reserve:'';
  }
  hud.hidden=!visible;
}
// Ticks every loaded SWEP, its timers and entities at about 20 Hz, sooner on a button press.
function updateAddonWeapon(dt){
  addonClock+=dt;
  for(const weapon of addonWeapons.values())tickAddonWeapon(weapon,dt);
  updateAmmoHud();
}
function tickAddonWeapon(weapon,dt){
  const equipped=!weapon.stripped&&activeWeapon===weapon.id;
  if(equipped!==weapon.equipped){
    weapon.equipped=equipped;
    if(!weapon.stripped)weapon.runtime.invoke(equipped?'Deploy':'Holster').then(events=>applyLuaWeaponEvents(weapon,events)).catch(error=>setSpawnStatus('SWEP ERROR: '+error.message));
  }
  weapon.view.update(dt,{equipped,firstPerson:cameraMode==='first',hand:rightHandBone||characterBody,yaw});
  if(!equipped||isDead)weapon.input.down1=weapon.input.press1=weapon.input.press2=weapon.input.pressR=false;
  weapon.sinceTick+=dt;
  const {press1,press2,pressR}=weapon.input;
  if(weapon.busy||(weapon.sinceTick<0.05&&!press1&&!press2&&!pressR))return;
  // The script works in Source units, Z up.
  const unit=weapon.unit,aim=camera.getWorldDirection(new THREE.Vector3());
  const message={now:addonClock,health,give:weapon.give||0,...weapon.input,downR:equipped&&keys.has('KeyR'),active:equipped&&!isDead,
    eye:[player.position.x/unit,-player.position.z/unit,(player.position.y+1.65)/unit],
    aim:[aim.x,-aim.z,aim.y],floor:player.position.y/unit};
  weapon.input.press1=weapon.input.press2=weapon.input.pressR=false;
  weapon.give=0;
  weapon.busy=true;weapon.sinceTick=0;
  weapon.runtime.step(message).then(result=>{
    if(addonWeapons.get(weapon.id)!==weapon)return;
    weapon.busy=false;
    // Several weapons run at once: apply only what this one changed.
    if(result.health!==message.health&&!isDead){health=Math.max(0,Math.min(100,health+result.health-message.health));updateHealthHud();if(health===0)triggerPlayerDeath();}
    weapon.ammo={clip:result.clip,reserve:result.reserve};
    weapon.view.syncEntities(result.ents||[]);
    applyLuaWeaponEvents(weapon,result.events);
  }).catch(error=>{
    setSpawnStatus(weapon.name+' STOPPED: '+(error?.message||error));
    disposeAddonWeapon(weapon);
  });
}
function applyLuaWeaponEvents(weapon,events){
  if(addonWeapons.get(weapon.id)!==weapon)return;
  for(const event of events||[]){
    if(event.type==='bullet'){
      camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
      const start=camera.position.clone();
      for(let i=0;i<Math.min(event.count,16);i++){
        const direction=physgunDirection.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(event.spread||0)).normalize();
        const geometry=new THREE.BufferGeometry().setFromPoints([start.clone().addScaledVector(direction,1),start.clone().addScaledVector(direction,60)]);
        const material=new THREE.LineBasicMaterial({color:0xffd27a,transparent:true,opacity:.9});
        const tracer=new THREE.Line(geometry,material);scene.add(tracer);
        shootCitizen(direction);
        setTimeout(()=>{scene.remove(tracer);geometry.dispose();material.dispose();},90);
      }
    }else if(event.type==='animation')weapon.view.play(event.name);
    else if(event.type==='sound')weapon.view.sound(event.name,event.id);
    else if(event.type==='soundstop')weapon.view.stopSound(event.id);
    else if(event.type==='soundvolume')weapon.view.soundVolume(event.id,event.volume);
    else if(event.type==='decal')weapon.view.decal(event.material,event.pos);
    else if(event.type==='effect')weapon.view.effect(event.points);
    else if(event.type==='particles')weapon.view.particles(event.list);
    else if(event.type==='burst')weapon.view.burst(event.name,event.pos);
    else if(event.type==='ammo')giveAddonAmmo(event.count,event.name);
    else if(event.type==='give')giveAddonWeapon(weapon,event.class);
    else if(event.type==='strip'){
      // The script removed its own weapon; what it spawned keeps running.
      weapon.stripped=true;
      if(activeWeapon===weapon.id)selectWeapon('physgun');
      removeAddonSlot(weapon.id);
      rememberWeapon(weapon.item,false);
      setSpawnStatus(weapon.name+' was used up. Spawn it again from the menu.');
    }else if(event.type==='unsupported'){
      weapon.problems.add(event.name);
      setSpawnStatus('Unsupported Lua in this weapon: '+event.name);
    }else if(event.type==='error'){
      weapon.problems.add(event.name);
      setSpawnStatus('SWEP Lua error: '+event.name);
    }
  }
}
function makeAddonFallbackTexture(){
   const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='#9b9b9b';ctx.fillRect(0,0,128,128);
   for(let y=0;y<128;y+=16)for(let x=0;x<128;x+=16){
     const n=125+Math.floor(Math.random()*35);
     ctx.fillStyle='rgb('+n+','+n+','+n+')';ctx.fillRect(x,y,16,16);
   }
   const texture=new THREE.CanvasTexture(canvas);
   texture.colorSpace=THREE.SRGBColorSpace;
   texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
   texture.repeat.set(2,2);
   return texture;
 }
 function prepareAddonModel(model){
   const fallback=makeAddonFallbackTexture();
   let meshCount=0,materialCount=0,missingTextureCount=0;
   model.traverse(object=>{
     if(!object.isMesh)return;
     meshCount++;object.castShadow=true;object.receiveShadow=true;
     const materials=Array.isArray(object.material)?object.material:[object.material];
     const prepared=materials.map(material=>{
       if(!material){material=new THREE.MeshStandardMaterial({color:0xb8b8b8});}
       materialCount++;
       if(!material.map){material.map=fallback;material.color?.set(0xffffff);material.needsUpdate=true;missingTextureCount++;}
       if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial){
         const converted=new THREE.MeshStandardMaterial({color:material.color?.clone?.()||new THREE.Color(0xb8b8b8),map:material.map||fallback,transparent:!!material.transparent,opacity:material.opacity??1,roughness:.82,metalness:0,side:material.side??THREE.FrontSide});
         material=converted;
       }
       if(material.map)material.map.colorSpace=THREE.SRGBColorSpace;
       material.roughness=Math.max(.65,material.roughness??.8);
       return material;
     });
     object.material=Array.isArray(object.material)?prepared:prepared[0];
   });
   return {meshCount,materialCount,missingTextureCount};
 }
 function normalizeAddonModel(model,targetHeight=1.7){
   model.updateMatrixWorld(true);
   let box=new THREE.Box3().setFromObject(model);
   let size=box.getSize(new THREE.Vector3());
   const largest=Math.max(size.x,size.y,size.z);
   if(Number.isFinite(largest)&&largest>0){
     const dimension=size.y>largest*.12?size.y:largest;
     const scale=targetHeight/dimension;
     model.scale.multiplyScalar(Math.min(1000,Math.max(.0001,scale)));
   }
   model.updateMatrixWorld(true);
   box.setFromObject(model);
   model.position.y-=box.min.y;
   model.updateMatrixWorld(true);
   return new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
 }
 // Source models are Z up and in inches.
 function uprightSourceModel(group){
   group.rotation.x=-Math.PI/2;
   const model=new THREE.Group();model.add(group);model.scale.setScalar(ADDON_UNIT);
   return model;
 }
 function dropToFloor(model){
   model.updateMatrixWorld(true);
   model.position.y-=new THREE.Box3().setFromObject(model,true).min.y;
 }
 // The model's own .phy shape, in the loaded model's space, or null.
 async function propHulls(addon,path,group){
   const {addonFiles}=await import('./source-model.js');
   const file=addonFiles(addon).get(path.toLowerCase().replace(/\.mdl$/,'.phy'));
   if(!file)return null;
   const data=file.data instanceof Blob?await file.data.arrayBuffer():file.data instanceof ArrayBuffer?file.data:file.data.slice().buffer;
   const {solids}=parsePHY(data);
   if(solids.length!==1)return null;
   let bone=null;
   group.traverse(o=>{if(o.isSkinnedMesh)bone||=o.skeleton.bones[0];});
   const box=new THREE.Box3().setFromObject(group,true);
   const turns=[p=>p,p=>[p[1],-p[0],p[2]],p=>[-p[1],p[0],p[2]],p=>[-p[0],-p[1],p[2]]];
   if(bone)turns.unshift(p=>new THREE.Vector3(...p).applyMatrix4(bone.matrixWorld).toArray());
   return fitHulls(solids[0].hulls,[box.min.toArray(),box.max.toArray()],turns);
 }
 async function spawnAddonProp(item){
   if(!ragdollWorld||isDead){setSpawnStatus('Physics is not ready yet. Try again when the world is loaded.');return;}
   try{
     setSpawnStatus('Loading '+item.name+' from '+item.addonName+'…');
     const addon=await cachedAddon(item.addonId);
     if(!addon)throw new Error('The addon is no longer installed.');
     const source=await (await import('./source-model.js')).loadAddonModel(addon,item.filePath);
     if(!source)throw new Error('The model file is missing.');
     source.group.updateMatrixWorld(true);
     const hulls=await propHulls(addon,item.filePath,source.group).catch(()=>null);
     const model=uprightSourceModel(source.group);
     model.updateMatrixWorld(true);
     const box=new THREE.Box3().setFromObject(model,true);
     if(box.isEmpty())throw new Error('The model has no visible mesh.');
     const size=box.getSize(new THREE.Vector3()),centre=box.getCenter(new THREE.Vector3());
     model.position.sub(centre);
     model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
     const mesh=new THREE.Group();mesh.add(model);
     camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
     const position=camera.position.clone().addScaledVector(physgunDirection,3+Math.max(size.x,size.z));
     position.y=Math.max(position.y,player.position.y+size.y/2+.1);
     mesh.position.copy(position);scene.add(mesh);
     const body=ragdollWorld.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x,position.y,position.z).setCcdEnabled(true).setLinearDamping(.08).setAngularDamping(.18));
     const shapes=[];
     if(hulls){
       mesh.updateMatrixWorld(true);
       const point=new THREE.Vector3();
       for(const hull of hulls){
         const points=new Float32Array(hull.flatMap(p=>mesh.worldToLocal(source.group.localToWorld(point.set(...p))).toArray()));
         const shape=RAPIER.ColliderDesc.convexHull(points);
         if(shape)shapes.push(shape);
       }
     }
     if(!shapes.length)shapes.push(RAPIER.ColliderDesc.cuboid(Math.max(.02,size.x/2),Math.max(.02,size.y/2),Math.max(.02,size.z/2)));
     for(const shape of shapes)ragdollWorld.createCollider(shape.setDensity(1.2).setFriction(.75).setRestitution(.08),body);
     const record={mesh,body,frozen:false,addonId:item.addonId};
     physgunProps.push(record);
     recordSpawnUndo(item.name,()=>removeProp(record),'prop');
     setSpawnStatus('Spawned '+item.name+'. Use the Physics Gun to grab it.');
   }catch(error){setSpawnStatus('MODEL LOAD ERROR: '+(error.message||String(error)));}
 }
 function removeProp(record){
   scene.remove(record.mesh);
   try{ragdollWorld.removeRigidBody(record.body);}catch{}
   const index=physgunProps.indexOf(record);if(index>=0)physgunProps.splice(index,1);
 }
 async function spawnAddonNpc(item){
   try{
     setSpawnStatus('Loading '+item.name+' from '+item.addonName+'…');
     const addon=await cachedAddon(item.addonId);
     if(!addon)throw new Error('The installed addon record could not be found.');
     let model=null,clips=[],sourceMode=false,sourceError=null;
     if(item.kind==='addon-source-model'){
       try{
         setSpawnStatus('Source loader: reading MDL, VVD and VTX directly…');
         const sourceModule=await import('./source-model.js');
         const source=await sourceModule.loadAddonModel(addon,item.filePath);
         if(!source)throw new Error('The model file is missing.');
         model=uprightSourceModel(source.group);
         clips=[...source.clips.values()].map(entry=>entry.clip);
         // Humanoid skeletons with no walk of their own get the shared Male 07 set.
         if(!clips.some(clip=>/walk|run/i.test(clip.name))){
           const shared=await retargetSharedAnimations(model).catch(()=>null);
           if(shared)clips=[...Object.values(shared),...clips];
         }
         sourceMode=true;
       }catch(error){
         sourceError=error;
         const fallbackPath=await window.GModAddonAI?.handleSourceModelFailure?.(addon,item,error);
         const fallbackFile=(addon.files||[]).find(entry=>entry.path===fallbackPath)||null;
         if(!fallbackFile)throw new Error('Source loader failed ('+(error.message||error)+') and AI could not find a GLB fallback.');
         setSpawnStatus('Source model failed. Hidden AI is preparing the GLB fallback…');
         const bytes=fallbackFile.data instanceof Blob?await fallbackFile.data.arrayBuffer():fallbackFile.data instanceof ArrayBuffer?fallbackFile.data:fallbackFile.data.buffer.slice(fallbackFile.data.byteOffset,fallbackFile.data.byteOffset+fallbackFile.data.byteLength);
         const gltf=await addonNpcLoader.parseAsync(bytes,'');
         model=gltf.scene;clips=gltf.animations||[];
       }
     }else{
       const file=(addon.files||[]).find(entry=>entry.path===item.filePath);
       if(!file?.data)throw new Error('The model file is missing from the installed addon.');
       const bytes=file.data instanceof Blob?await file.data.arrayBuffer():file.data instanceof ArrayBuffer?file.data:file.data.buffer.slice(file.data.byteOffset,file.data.byteOffset+file.data.byteLength);
       const gltf=await addonNpcLoader.parseAsync(bytes,'');
       model=gltf.scene;clips=gltf.animations||[];
     }
     const appearance=prepareAddonModel(model);
     if(sourceMode)dropToFloor(model);else normalizeAddonModel(model,1.7);
     camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
     const forward=new THREE.Vector3(physgunDirection.x,0,physgunDirection.z).normalize();
     model.position.copy(camera.position).addScaledVector(forward,4.5);
     model.position.y=player.position.y;
     model.rotation.y=yaw;
     scene.add(model);
     const mixer=new THREE.AnimationMixer(model);
     // Source sequences say what they are through their activity; names are the fallback.
     const pick=(activity,name)=>clips.find(clip=>clip.userData?.activity?.startsWith(activity))||clips.find(clip=>name.test(clip.name));
     const idleClip=pick('ACT_IDLE',/idle/i),walkClip=pick('ACT_WALK',/walk/i)||pick('ACT_RUN',/run/i);
     const preferred=idleClip||walkClip||clips[0];
     const actor={model,mixer,item,mode:spawnNpcAi?.value||'hostile',speed:1.35,think:0};
     if(preferred)(actor.action=mixer.clipAction(preferred)).play();
     if(idleClip&&walkClip)Object.assign(actor,{idle:mixer.clipAction(idleClip),walk:mixer.clipAction(walkClip)});
     addonNpcActors.push(actor);
     setSpawnStatus('Spawned '+item.name+'. '+(sourceMode?'Loaded directly from Source MDL/VVD/VTX. ':'')+appearance.meshCount+' meshes prepared; '+appearance.missingTextureCount+' fallback textures added. '+(clips.length?'Playing '+clips.length+' included animation clip(s).':(sourceMode?'It has no animation this loader can read.':'No skeletal animation was included.'))+(sourceError?' AI used the GLB fallback after Source loading failed.':'')+' AI: '+(spawnNpcAi?.selectedOptions?.[0]?.textContent||'Hostile'));
   }catch(error){setSpawnStatus('NPC LOAD ERROR: '+(error.message||String(error)));}
 }
 function updateAddonNpcAI(dt){
   for(const actor of addonNpcActors){
     actor.mixer.update(dt);
     const moving=actor.mode!=='idle'&&Math.hypot(player.position.x-actor.model.position.x,player.position.z-actor.model.position.z)>(actor.mode==='friendly'?3.2:1.8)+.05;
     const next=moving?actor.walk:actor.idle;
     if(next&&next!==actor.action){next.reset().play();actor.action.crossFadeTo(next,.25,false);actor.action=next;}
     if(actor.mode==='idle')continue;
     const dx=player.position.x-actor.model.position.x;
     const dz=player.position.z-actor.model.position.z;
     const distance=Math.hypot(dx,dz);
     const desired=actor.mode==='friendly'?3.2:1.8;
     if(distance>desired&&distance>.001){
       const step=Math.min(distance-desired,actor.speed*dt);
       actor.model.position.x+=(dx/distance)*step;
       actor.model.position.z+=(dz/distance)*step;
       actor.model.rotation.y=Math.atan2(dx,dz);
     }
   }
 }

 let activeSpawnCategory='props';
 const spawnedNpcs=[];
 const spawnUndoStack=[];
 function recordSpawnUndo(label,undo,kind='entity'){
   spawnUndoStack.push({label,undo,kind});
   if(spawnUndoStack.length>100)spawnUndoStack.shift();
 }
 function undoLastSpawn(){
   const entry=spawnUndoStack.pop();
   if(!entry){setSpawnStatus('Nothing to undo yet. Spawn a prop first.');return;}
   try{entry.undo();setSpawnStatus('Undid: '+entry.label+'.');}
   catch(error){setSpawnStatus('UNDO ERROR: '+(error?.message||String(error)));}
 }
 const citizens=[];
 const npcRay=new THREE.Raycaster();
 async function spawnCitizen(item){
   if(!ragdollWorld||!mapData){setSpawnStatus('Physics is not ready yet. Try again when the world is loaded.');return;}
   camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
   const flat=new THREE.Vector3(physgunDirection.x,0,physgunDirection.z).normalize();
   const [dx,dz]=mapData.slide(player.position,flat.x*4,flat.z*4);
   const position=player.position.clone().add(new THREE.Vector3(dx,0,dz));
   const floor=mapData.groundHeight(position.x,position.y+2,position.z,0);
   if(floor!==null)position.y=floor;
   position.y+=.5; // dropped in, so gravity visibly settles it
   const map=mapData;
   setSpawnStatus('Spawning '+item.name+'…');
   try{
     const npc=await createNpc(RAPIER,ragdollWorld,scene,item.model,position,characterTurn);
     if(map!==mapData){removeNpc(ragdollWorld,npc);return;}
     citizens.push(npc);
     recordSpawnUndo(item.name,()=>{if(heldNpc===npc)releaseNpc();removeNpc(ragdollWorld,npc);const i=citizens.indexOf(npc);if(i>=0)citizens.splice(i,1);},'npc');
     setSpawnStatus('Spawned '+item.name+'. GRAB picks them up; punch them with Hands to make them run.');
   }catch(error){console.warn(error);setSpawnStatus('Could not spawn '+item.name+': '+(error?.message||error));}
 }
 function clearCitizens(){releaseNpc();for(const npc of citizens.splice(0))removeNpc(ragdollWorld,npc);}
 // The NPC under the crosshair with no wall in between.
 function aimNpc(direction){
   camera.updateMatrixWorld(true);
   npcRay.set(camera.position,direction);
   const wall=mapData?npcRay.intersectObjects(mapData.collisionMeshes,false)[0]:null;
   return pickNpc(citizens,npcRay.ray,Math.min(60,wall?.distance??60));
 }
 function shootCitizen(direction){const npc=aimNpc(direction);if(npc)hitNpc(npc);}
 function punchCitizen(){
   if(isDead||activeWeapon!=='hands')return;
   const npc=aimNpc(camera.getWorldDirection(new THREE.Vector3()));
   if(npc&&npc.group.position.distanceTo(player.position)<2.2)hitNpc(npc);
 }
 const spawnCatalog={
   npcs:[
     {name:'Male 07',desc:'Citizen: wanders, flees when hit',icon:'👨',kind:'citizen',model:'male_07',color:0x4b83bd},
     {name:'Female 01',desc:'Citizen: wanders, flees when hit',icon:'👩',kind:'citizen',model:'female_01',color:0xbd4b83},
     {name:'Citizen',desc:'Friendly civilian dummy',icon:'🧍',kind:'npc',color:0x4b83bd},
     {name:'Combine Soldier',desc:'Combine-style dummy NPC',icon:'🪖',kind:'npc',color:0x627b73},
     {name:'Zombie',desc:'Undead dummy NPC',icon:'🧟',kind:'npc',color:0x718b50},
     {name:'Headcrab',desc:'Small creature dummy',icon:'🕷️',kind:'npc-small',color:0x9caa57}
   ],
   maps:[
     {name:'gm_flatgrass',desc:'Classic Flatgrass sandbox map',icon:'🌱',kind:'map',mapId:'flatgrass',color:0x4d9b52},
     {name:'gm_construct',desc:'Construct sandbox map (converted GLB)',icon:'🏙️',kind:'map',mapId:'construct',color:0x6d9bc4}
   ],
   props:[
     {name:'Wooden Crate',desc:'Spawn a physics cube',icon:'📦',kind:'prop-cube',color:0x9b713e},
     {name:'Metal Sphere',desc:'Spawn a rolling physics ball',icon:'⚙️',kind:'prop-sphere',color:0x9aa8b5},
     {name:'Barrel',desc:'Spawn a physics cylinder',icon:'🛢️',kind:'prop-barrel',color:0x567d9b}
   ],
   weapons:[
     {name:'Physics Gun',desc:'Your current equipped tool',icon:'🔫',kind:'weapon',color:0x258bff}
   ],
   vehicles:[
     {name:'Sandbox Buggy',desc:'Spawn a display buggy (not drivable yet)',icon:'🚙',kind:'vehicle',color:0x4f9c69}
   ],
   entities:[
     {name:'Point Light',desc:'Spawn a glowing light entity',icon:'💡',kind:'light',color:0xffdf74},
     {name:'Test Dummy',desc:'Spawn a simple target dummy',icon:'🎯',kind:'npc',color:0xb45a5a}
   ],
   effects:[
     {name:'Energy Burst',desc:'Play a short visual effect',icon:'✨',kind:'effect',color:0x59caff},
     {name:'Smoke Puff',desc:'Create a short visual effect',icon:'💨',kind:'smoke',color:0x9caab5}
   ],
   tools:[{name:'Physics Gun',desc:'Grab, move and freeze physics props',icon:'🔫',kind:'tool',color:0x258bff},{name:'Tool Gun',desc:'Tool modes are not implemented yet',icon:'🛠️',kind:'unavailable',color:0x62a6c9}],
   utilities:[{name:'Cleanup Props',desc:'Remove spawned physics props',icon:'🧹',kind:'cleanup',color:0x8bb8d8},{name:'Undo Last Spawn',desc:'Remove the most recently spawned prop or dummy',icon:'↶',kind:'undo',color:0x8bb8d8}],
   postprocess:[{name:'Color Correction',desc:'Post-processing controls coming soon',icon:'🎨',kind:'unavailable',color:0xb48cff},{name:'Bloom',desc:'Post-processing controls coming soon',icon:'✨',kind:'unavailable',color:0xb48cff},{name:'Motion Blur',desc:'Post-processing controls coming soon',icon:'💨',kind:'unavailable',color:0xb48cff}],
   dupes:[{name:'Duplication Tool',desc:'Paste and save contraptions coming soon',icon:'📋',kind:'unavailable',color:0x9aa8b5}],
   saves:[{name:'Saved Games',desc:'Save and load support coming soon',icon:'💾',kind:'unavailable',color:0x9aa8b5}]
 };
 function spawnPreview(item){
   const hex='#'+Number(item.color).toString(16).padStart(6,'0');
   const name=(item.name||'').toLowerCase();
   const isNpc=item.kind==='npc'||item.kind==='npc-small'||item.kind==='addon-npc';
   if(isNpc){
     const zombie=name.includes('zombie'),combine=name.includes('combine')||name.includes('soldier'),headcrab=name.includes('headcrab')||item.kind==='npc-small';
     const skin=zombie?'#82966a':combine?'#b7c2c9':'#d5ad89';
     const clothes=zombie?'#53634b':combine?'#405d68':hex;
     const head=headcrab
       ? '<path d="M113 91 Q104 56 130 43 Q160 25 190 43 Q216 57 207 91 Q196 116 160 117 Q124 116 113 91Z" fill="#9caa57" stroke="#4f613b" stroke-width="5"/><path d="M124 76L91 55L106 91M196 76L229 55L214 91" fill="#9caa57" stroke="#4f613b" stroke-width="5"/><circle cx="142" cy="76" r="6" fill="#e5d9a0"/><circle cx="178" cy="76" r="6" fill="#e5d9a0"/>'
       : '<path d="M137 49 Q160 27 183 49 L187 84 Q183 109 160 112 Q137 109 133 84Z" fill="'+skin+'" stroke="#4d5358" stroke-width="3"/>';
     const helmet=combine?'<path d="M128 57 Q130 22 160 20 Q190 22 192 57 L185 67 L135 67Z" fill="#526b72" stroke="#1d303b" stroke-width="5"/><path d="M137 58H183" stroke="#a9bbc0" stroke-width="5"/>':'';
     const eyes=zombie?'<path d="M143 76L153 80M169 80L179 73" stroke="#342f28" stroke-width="6"/>':'<path d="M145 78H151M169 78H175" stroke="#26313a" stroke-width="5"/>';
     const body=headcrab?'': '<path d="M132 112 L188 112 L210 171 L185 178 L177 143 L176 176 L144 176 L143 143 L135 178 L110 171Z" fill="'+clothes+'" stroke="#263746" stroke-width="5"/><path d="M132 118L105 153L91 145M188 118L215 153L229 145" fill="none" stroke="'+clothes+'" stroke-width="17" stroke-linecap="round"/>';
     const art='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 190"><defs><linearGradient id="bg" x2="0" y2="1"><stop stop-color="#dce2e7"/><stop offset="1" stop-color="#aeb8c1"/></linearGradient><linearGradient id="coat" x2="0" y2="1"><stop stop-color="'+clothes+'"/><stop offset="1" stop-color="#263746"/></linearGradient></defs><rect width="320" height="190" fill="url(#bg)"/><path d="M0 164H320" stroke="#87939d" stroke-width="2"/><ellipse cx="160" cy="178" rx="77" ry="8" fill="#65717b" opacity=".25"/>'+body+'<g>'+head+helmet+eyes+'</g></svg>';
     return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(art);
   }
   const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#263e52"/><stop offset="1" stop-color="#0b1722"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><circle cx="160" cy="87" r="55" fill="'+hex+'" opacity=".2"/><circle cx="160" cy="87" r="43" fill="none" stroke="'+hex+'" stroke-width="3" opacity=".8"/><text x="160" y="112" font-size="76" text-anchor="middle">'+item.icon+'</text><path d="M18 154H302" stroke="'+hex+'" stroke-width="3" opacity=".65"/></svg>';
   return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
 }
 function setSpawnStatus(message){if(spawnStatus)spawnStatus.textContent=message;const mapStatus=document.getElementById('map-selector-status');if(mapStatus)mapStatus.textContent=message;}
 function openSpawnMenu(){
   if(!spawnMenu)return;
   spawnMenu.classList.remove('spawn-menu-hidden');
   spawnMenu.setAttribute('aria-hidden','false');
   document.body.classList.add('spawn-menu-active');
   renderSpawnItems();
   document.exitPointerLock?.();
 }
 function closeSpawnMenu(){
   if(!spawnMenu)return;
   spawnMenu.classList.add('spawn-menu-hidden');
   spawnMenu.setAttribute('aria-hidden','true');
   document.body.classList.remove('spawn-menu-active');
 }
 function renderSpawnItems(){
   if(!spawnItems)return;
   spawnItems.replaceChildren();
   const query=(spawnSearch?.value||'').trim().toLowerCase();
   const source=activeSpawnCategory==='addon-npcs'?addonNpcItems:activeSpawnCategory==='addon-weapons'?installedAddonWeapons:activeSpawnCategory==='addon-entities'?installedAddonEntities:activeSpawnCategory==='props'?[...(spawnCatalog.props||[]),...installedAddonProps]:(spawnCatalog[activeSpawnCategory]||[]);
   const entries=source.filter(item=>(item.name+' '+item.desc).toLowerCase().includes(query));
   if(!entries.length){const empty=document.createElement('p');empty.className='spawn-empty';empty.textContent='No items match this search.';spawnItems.append(empty);return;}
   for(const item of entries){
     const card=document.createElement('button');card.type='button';card.className='spawn-item';
     const image=document.createElement('img');image.alt=item.name+' preview';image.loading='lazy';image.src=spawnPreview(item);
     const title=document.createElement('strong');title.textContent=item.name;
     const desc=document.createElement('small');desc.textContent=item.desc;
     card.append(image,title,desc);
     if(item.kind==='addon-prop'){const tag=document.createElement('span');tag.className='spawn-addon-tag';tag.textContent=item.role==='weapon'?'ADDON WEAPON MODEL':'ADDON PROP';card.append(tag);}
     if(item.kind==='addon-npc'||item.kind==='addon-source-model'||item.kind==='addon-weapon'){const tag=document.createElement('span');tag.className='spawn-addon-tag';tag.textContent=item.kind==='addon-weapon'?'INSTALLED ADDON · SWEP DETECTED':item.kind==='addon-source-model'?'SOURCE MDL · DIRECT LOAD':'INSTALLED ADDON · GLB / AI FALLBACK';card.append(tag);}
     card.addEventListener('click',()=>item.kind==='addon-npc'||item.kind==='addon-source-model'?spawnAddonNpc(item):item.kind==='addon-weapon'?loadAddonWeapon(item):item.kind==='addon-entity'?spawnAddonEntity(item):item.kind==='addon-prop'?spawnAddonProp(item):spawnMenuItem(item));
     spawnItems.append(card);
   }
 }
 function spawnNpc(item){
   const group=new THREE.Group();
   const material=new THREE.MeshStandardMaterial({color:item.color,roughness:.8});
   const skin=new THREE.MeshStandardMaterial({color:0xc9a987,roughness:.9});
   const head=new THREE.Mesh(new THREE.SphereGeometry(item.kind==='npc-small'?.23:.27,12,10),skin);
   head.position.y=item.kind==='npc-small'?.38:1.48;
   group.add(head);
   if(item.kind==='npc-small'){
     const body=new THREE.Mesh(new THREE.SphereGeometry(.34,12,10),material);body.position.y=.2;group.add(body);
   }else{
     const body=new THREE.Mesh(new THREE.CapsuleGeometry(.28,.68,4,8),material);body.position.y=.82;group.add(body);
     for(const side of [-1,1]){
       const arm=new THREE.Mesh(new THREE.CapsuleGeometry(.09,.48,3,6),material);
       arm.position.set(side*.38,.91,0);arm.rotation.z=side*-.16;group.add(arm);
     }
     for(const side of [-1,1]){
       const leg=new THREE.Mesh(new THREE.CapsuleGeometry(.11,.48,3,6),material);
       leg.position.set(side*.14,.25,0);group.add(leg);
     }
   }
   group.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
   camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
   group.position.copy(camera.position).addScaledVector(physgunDirection,4.5);
   group.position.y=Math.max(.1,group.position.y);
   group.rotation.y=yaw;
   scene.add(group);spawnedNpcs.push(group);
   recordSpawnUndo(item.name,()=>{scene.remove(group);const index=spawnedNpcs.indexOf(group);if(index>=0)spawnedNpcs.splice(index,1);},'npc');
   setSpawnStatus('Spawned '+item.name+'. NPCs are visual dummies for now; AI behaviour is not enabled.');
 }
 function spawnMenuProp(kind,color){
   if(!ragdollWorld||isDead){setSpawnStatus('Physics is not ready yet. Try again when the world is loaded.');return;}
   camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
   const position=camera.position.clone().addScaledVector(physgunDirection,5);
   position.y=Math.max(position.y,1);
   let geometry,collider;
   if(kind==='prop-sphere'){geometry=new THREE.SphereGeometry(.42,16,12);collider=RAPIER.ColliderDesc.ball(.42);}
   else if(kind==='prop-barrel'){geometry=new THREE.CylinderGeometry(.38,.38,.85,12);collider=RAPIER.ColliderDesc.cylinder(.425,.38);}
   else{geometry=new THREE.BoxGeometry(.8,.8,.8);collider=RAPIER.ColliderDesc.cuboid(.4,.4,.4);}
   const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color,roughness:.78,metalness:kind==='prop-sphere'?.35:.05}));
   mesh.castShadow=true;mesh.receiveShadow=true;mesh.position.copy(position);scene.add(mesh);
   const body=ragdollWorld.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x,position.y,position.z).setCanSleep(false).setLinearDamping(.08).setAngularDamping(.18));
   ragdollWorld.createCollider(collider.setDensity(1.2).setFriction(.75).setRestitution(.08),body);
   const propRecord={mesh,body,frozen:false};
   physgunProps.push(propRecord);
   recordSpawnUndo(kind.replace('prop-',' ') .trim(),()=>{scene.remove(mesh);try{ragdollWorld.removeRigidBody(body);}catch{}const index=physgunProps.indexOf(propRecord);if(index>=0)physgunProps.splice(index,1);},'prop');
   setSpawnStatus('Spawned '+kind.replace('prop-','')+'. Use the Physics Gun to grab it.');
 }
 function spawnMenuItem(item){
   if(item.kind==='citizen'){spawnCitizen(item);return;}
   if(item.kind==='npc'||item.kind==='npc-small'){spawnNpc(item);return;}
   if(item.kind.startsWith('prop-')){spawnMenuProp(item.kind,item.color);return;}
   if(item.kind==='map'){switchSandboxMap(item.mapId || 'flatgrass');return;}
   if(item.kind==='weapon'){setSpawnStatus('The Physics Gun is already equipped. More weapon models and weapon behaviour are not installed yet.');return;}
   if(item.kind==='tool'){setSpawnStatus('Use the Physics Gun for grabbing and freezing props.');return;}
   if(item.kind==='cleanup'){for(const prop of [...physgunProps]){scene.remove(prop.mesh);try{ragdollWorld.removeRigidBody(prop.body);}catch{}}physgunProps.length=0;for(let i=spawnUndoStack.length-1;i>=0;i--)if(spawnUndoStack[i].kind==='prop')spawnUndoStack.splice(i,1);setSpawnStatus('Cleaned up spawned physics props.');return;}
   if(item.kind==='undo'){undoLastSpawn();return;}
   if(item.kind==='unavailable'){setSpawnStatus(item.desc);return;}
   if(item.kind==='vehicle'){
     const group=new THREE.Group(),body=new THREE.Mesh(new THREE.BoxGeometry(1.8,.55,2.8),new THREE.MeshStandardMaterial({color:item.color,metalness:.35,roughness:.5}));
     body.position.y=.65;group.add(body);
     for(const x of [-.72,.72])for(const z of [-.85,.85]){const wheel=new THREE.Mesh(new THREE.CylinderGeometry(.28,.28,.18,12),new THREE.MeshStandardMaterial({color:0x17191d}));wheel.rotation.z=Math.PI/2;wheel.position.set(x,.32,z);group.add(wheel);}
     camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);group.position.copy(camera.position).addScaledVector(physgunDirection,5);group.position.y=Math.max(0,group.position.y);scene.add(group);
     setSpawnStatus('Buggy preview spawned. Driving physics is not enabled yet.');return;
   }
   if(item.kind==='light'){
     camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
     const lamp=new THREE.PointLight(item.color,3,12);lamp.position.copy(camera.position).addScaledVector(physgunDirection,4);lamp.position.y=Math.max(1,lamp.position.y);scene.add(lamp);
     const bulb=new THREE.Mesh(new THREE.SphereGeometry(.18,10,8),new THREE.MeshBasicMaterial({color:item.color}));lamp.add(bulb);
     setSpawnStatus('Spawned a point light.');return;
   }
   if(item.kind==='effect'||item.kind==='smoke'){
     camera.updateMatrixWorld(true);camera.getWorldDirection(physgunDirection);
     const group=new THREE.Group();group.position.copy(camera.position).addScaledVector(physgunDirection,4);
     const color=item.kind==='smoke'?0x9caab5:item.color;
     for(let i=0;i<12;i++){const particle=new THREE.Mesh(new THREE.SphereGeometry(.12+Math.random()*.16,7,6),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.8}));particle.position.set((Math.random()-.5)*1.4,(Math.random()-.5)*1.4,(Math.random()-.5)*1.4);group.add(particle);}
     scene.add(group);let age=0;
     const effectTick=()=>{age+=.04;group.scale.multiplyScalar(1.025);group.children.forEach(p=>{p.material.opacity=Math.max(0,.8-age*.025);});if(age>1.4){scene.remove(group);group.traverse(o=>{if(o.material)o.material.dispose();if(o.geometry)o.geometry.dispose();});}else requestAnimationFrame(effectTick);};effectTick();
     setSpawnStatus('Spawned '+item.name+'.');return;
   }
 }
 document.getElementById('spawn-menu-open')?.addEventListener('click',openSpawnMenu);
 document.getElementById('spawn-menu-close')?.addEventListener('click',closeSpawnMenu);
 spawnMenu?.addEventListener('click',event=>{if(event.target===spawnMenu)closeSpawnMenu();});
 spawnCategories.forEach(button=>button.addEventListener('click',()=>{
   activeSpawnCategory=button.dataset.spawnCategory;
   spawnCategories.forEach(tab=>tab.classList.toggle('active',tab===button));
   if(spawnAddonTools)spawnAddonTools.hidden=activeSpawnCategory!=='addon-npcs';
   renderSpawnItems();
   if(activeSpawnCategory.startsWith('addon-')||activeSpawnCategory==='props')refreshAddonNpcItems();
 }));
 spawnSearch?.addEventListener('input',renderSpawnItems);
 spawnAddonRefresh?.addEventListener('click',refreshAddonNpcItems);
 addEventListener('keydown',event=>{if(event.code==='Escape'&&!spawnMenu?.classList.contains('spawn-menu-hidden'))closeSpawnMenu();});
 renderSpawnItems();
 // Bridge for src/touch-controls.js: exposes existing spawn-menu actions only (no new behaviour).
 window.gmodTouchApi=Object.freeze({openSpawnMenu,closeSpawnMenu,undoLastSpawn});

// =====================================
// GMod weapon selection: keyboard, mouse wheel and touch UI
// =====================================
const weaponSelector = document.getElementById('weapon-selector');
const weaponSelectorStatus = document.getElementById('weapon-selector-status');
const weaponSelectOpen = document.getElementById('weapon-select-open');
const weaponSlotButtons = [...document.querySelectorAll('[data-equip-weapon]')];

function refreshWeaponSelector() {
  weaponSlotButtons.forEach(button => {
    const selected = button.dataset.equipWeapon === activeWeapon;
    button.classList.toggle('selected', selected);
    const state = button.querySelector('.weapon-slot-state');
    if (state) state.textContent = selected ? 'EQUIPPED' : 'SELECT';
  });
  if (weaponSelectorStatus) weaponSelectorStatus.textContent =
    activeWeapon === 'physgun' ? 'Physics Gun equipped.' : activeWeapon === 'hands' ? 'Hands selected — no weapon equipped.' : (activeAddonSWEP?.name||'Addon SWEP')+' equipped. Lua methods run in the isolated runtime.';
  document.body.classList.toggle('hands-equipped', activeWeapon === 'hands');
  const addonEquipped=Boolean(activeAddonSWEP&&activeWeapon===activeAddonSWEP.id);
  const touchAction=document.getElementById('grab');
  const secondaryAction=document.getElementById('freeze');
  const reloadAction=document.getElementById('rotate');
  if(touchAction)touchAction.textContent=addonEquipped?'FIRE':activeWeapon==='hands'?'PUNCH':'GRAB';
  if(secondaryAction)secondaryAction.textContent=addonEquipped?'SECONDARY':'FREEZE';
  if(reloadAction){reloadAction.textContent=addonEquipped?'RELOAD':'ROTATE';reloadAction.setAttribute('aria-label',addonEquipped?'Reload weapon':'Rotate held prop');reloadAction.setAttribute('aria-pressed',addonEquipped?'false':String(physgunMobileRotate));reloadAction.classList.toggle('is-active',!addonEquipped&&physgunMobileRotate);}
}

function selectWeapon(name) {
  if (name !== 'physgun' && name !== 'hands' && !addonWeapons.has(name)) return;
  // Release any held button on the weapon being put away.
  if (activeAddonSWEP && activeAddonSWEP.id !== name) activeAddonSWEP.input.down1 = false;
  activeAddonSWEP = addonWeapons.get(name) || null;
  if (activeWeapon === name) {
    toggleWeaponSelector(false);
    return;
  }
  endPhysgunHold();
  activeWeapon = name;
  weaponEquipProgress = 0;
  refreshWeaponSelector();
  toggleWeaponSelector(false);
}

function toggleWeaponSelector(force) {
  if (!weaponSelector) return;
  const open = typeof force === 'boolean' ? force : !weaponSelector.classList.contains('open');
  weaponSelector.classList.toggle('open', open);
  weaponSelector.setAttribute('aria-hidden', String(!open));
  if (open) document.exitPointerLock?.();
}

function cycleWeapon(direction) {
  selectWeapon(direction < 0 ? 'physgun' : 'hands');
}

weaponSelectOpen?.addEventListener('click', () => toggleWeaponSelector());
document.getElementById('weapon-selector-close')?.addEventListener('click', () => toggleWeaponSelector(false));
weaponSlotButtons.forEach(button => {
  button.addEventListener('click', () => selectWeapon(button.dataset.equipWeapon));
});
weaponSelector?.addEventListener('click', event => {
  if (event.target === weaponSelector) toggleWeaponSelector(false);
});
refreshWeaponSelector();
window.addEventListener('pointerup', () => { if (activeAddonSWEP) activeAddonSWEP.input.down1 = false; });
window.addEventListener('keydown', (event) => {
  if (event.code === 'KeyR' && !event.repeat && activeAddonSWEP && activeWeapon === activeAddonSWEP.id) activeAddonSWEP.input.pressR = true;
});

const mobileGrabButton = document.getElementById('grab');
if (mobileGrabButton) {
  mobileGrabButton.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    mobileGrabButton.setPointerCapture(event.pointerId);
    if (activeAddonSWEP && activeWeapon === activeAddonSWEP.id) {
      activeAddonSWEP.input.down1 = activeAddonSWEP.input.press1 = true;
    } else {
      punchCitizen();
      beginPhysgunHold();
    }
  });
  const releaseGrab = (event) => {
    event.preventDefault();
    if (activeAddonSWEP && activeWeapon === activeAddonSWEP.id) activeAddonSWEP.input.down1 = false;
    else endPhysgunHold();
  };
  mobileGrabButton.addEventListener('pointerup', releaseGrab);
  mobileGrabButton.addEventListener('pointercancel', releaseGrab);
  mobileGrabButton.addEventListener('lostpointercapture', releaseGrab);
}
document.getElementById('freeze')?.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  if(activeAddonSWEP&&activeWeapon===activeAddonSWEP.id){activeAddonSWEP.input.press2=true;return;}
  if (activeWeapon === 'physgun') freezeHeldPhysgunProp();
});
const mobileRotateButton = document.getElementById('rotate');
if (mobileRotateButton) {
  mobileRotateButton.addEventListener('click', () => {
    if(activeAddonSWEP&&activeWeapon===activeAddonSWEP.id){
      activeAddonSWEP.input.pressR=true;
      return;
    }
    physgunMobileRotate = !physgunMobileRotate;
    mobileRotateButton.setAttribute('aria-pressed', String(physgunMobileRotate));
    mobileRotateButton.classList.toggle('is-active', physgunMobileRotate);
  });
}
renderer.domElement.addEventListener('pointerdown', (event) => {
  if(activeAddonSWEP&&activeWeapon===activeAddonSWEP.id){
    // Touch look-drags must not fire; mobile uses the FIRE button.
    if(event.pointerType!=='touch'){
      if(event.button===0)activeAddonSWEP.input.down1=activeAddonSWEP.input.press1=true;
      else if(event.button===2)activeAddonSWEP.input.press2=true;
    }
    return;
  }
  if (event.button === 0 && activeWeapon === 'physgun') beginPhysgunHold();
  // A touch look-drag must not count as a punch.
  if (event.button === 0 && event.pointerType !== 'touch') punchCitizen();
  if (event.button === 2 && activeWeapon === 'physgun') freezeHeldPhysgunProp();
});
addEventListener('pointerup', (event) => {
  if (event.button === 0) endPhysgunHold();
});
renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
addEventListener('blur', endPhysgunHold);
addEventListener('wheel', (event) => {
  if (heldPhysgunProp || heldNpc) {
    physgunHoldDistance = THREE.MathUtils.clamp(
      physgunHoldDistance + Math.sign(event.deltaY) * 0.7, 2.5, 18
    );
    return;
  }
  if (startupMenu && !startupMenu.classList.contains('menu-hidden')) return;
  if (spawnMenu && !spawnMenu.classList.contains('spawn-menu-hidden')) return;
  if (weaponSelector?.classList.contains('open')) return;
  cycleWeapon(event.deltaY);
}, { passive: true });

function mapTitle(mapId) {
  return mapId.startsWith('addon:') ? mapId.split('/').pop().replace(/\.bsp$/i, '') : 'gm_' + mapId;
}
async function switchSandboxMap(mapId) {
  const addonMap = mapId.match(/^addon:([^:]+):(.+)$/);
  if (!addonMap && mapId !== 'flatgrass' && mapId !== 'construct') return;
  if (mapData?.id === mapId) {
    setSpawnStatus(mapTitle(mapId) + ' is already loaded.');
    return;
  }

  setSpawnStatus('Loading ' + mapTitle(mapId) + '…');
  const previousMap = mapData;
  try {
    let nextMap;
    if (addonMap) {
      const addon = await cachedAddon(addonMap[1]);
      if (!addon) throw new Error('The addon is no longer installed.');
      nextMap = await (await import('./addon-map.js')).loadAddonMap(scene, addon, addonMap[2], { renderer });
    } else {
      nextMap = mapId === 'construct'
        ? await loadConstructMap(scene, { renderer })
        : await loadFlatgrassMap(scene, { renderer });
    }

    if (previousMap?.visual) scene.remove(previousMap.visual);
    // Free the old addon map's buffers; phones have little graphics memory.
    if (String(previousMap?.id).startsWith('addon:')) previousMap.visual.traverse((object) => {
      object.geometry?.dispose();
      object.material?.lightMap?.dispose();
    });
    mapData = nextMap;
    mapData.id = mapId;
    applyGModVisualEffects(mapData.visual);
    applyMapLighting(mapId);

    stopPlayerRagdoll();
    player.position.copy(mapData.spawn.position);
    yaw = mapData.spawn.yaw || 0;
    cameraYaw = yaw;
    cameraPitch = pitch;
    player.rotation.set(0, yaw, 0);
    verticalVelocity = 0;
    // Let gravity settle the player onto the detected Construct surface.
    grounded = false;
    airborneStartY = null;

    rebuildMapPhysicsColliders();
    clearCitizens();
    setSpawnStatus('Loaded ' + mapTitle(mapId) + '!' + (nextMap.flatMaterials ? ' ' + nextMap.flatMaterials + ' material(s) not in the addon are shown as flat colour.' : '') + (nextMap.notes?.length ? ' ' + nextMap.notes.join('; ') + '.' : ''));
    console.info('Map switched:', mapId, 'spawn:', mapData.spawn.position);
  } catch (error) {
    console.error('Map switch failed:', error);
    setSpawnStatus('MAP LOAD FAILED: ' + (error?.message || String(error)));
  }
}


const mapSelector = document.getElementById('map-selector');
function openMapSelector() {
  if (!mapSelector) return;
  mapSelector.classList.remove('map-selector-hidden');
  mapSelector.setAttribute('aria-hidden', 'false');
  document.exitPointerLock?.();
  const inGame = isGameStarted();
  chooseMap(mapData?.id || 'flatgrass');
  refreshAddonNpcItems();
  document.getElementById('map-selector-close').textContent = inGame ? '◀ Back to Game' : '◀ Back to Main Menu';
  document.getElementById('map-players').hidden = inGame;
  document.getElementById('map-selector-status').textContent = 'Current map: ' + mapTitle(mapData?.id || 'flatgrass');
}
const mapCards = [...document.querySelectorAll('[data-map-id]')];
// Maps found in installed addons get cards next to the built-in ones.
function renderAddonMapCards() {
  const grid = document.querySelector('.ng-grid');
  if (!grid) return;
  const wanted = new Map(installedAddonMaps.map((map) => ['addon:' + map.addonId + ':' + map.path, map]));
  // Cards already on screen stay, so a rescan never pulls one from under a tap.
  for (let i = mapCards.length - 1; i >= 0; i--) {
    const id = mapCards[i].dataset.mapId;
    if (id.startsWith('addon:') && !wanted.delete(id)) mapCards.splice(i, 1)[0].remove();
  }
  for (const [id, map] of wanted) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'map-choice' + (chosenMap === id ? ' selected' : '');
    card.dataset.mapId = id;
    card.title = map.addonName;
    card.append(Object.assign(document.createElement('span'), { textContent: map.name }));
    bindMapCard(card);
    mapCards.push(card);
    grid.append(card);
  }
  filterMaps();
}
let chosenMap = 'flatgrass';
let mapCategory = 'Sandbox';
let favouriteMaps = [];
try { favouriteMaps = JSON.parse(localStorage.getItem('gmod-favourite-maps')) || []; } catch (_) {}
function chooseMap(mapId) {
  chosenMap = mapId;
  for (const card of mapCards) card.classList.toggle('selected', card.dataset.mapId === mapId);
  document.getElementById('map-chosen').textContent = mapTitle(mapId);
}
function filterMaps() {
  const query = document.getElementById('map-search').value.trim().toLowerCase();
  for (const card of mapCards) {
    const favourite = favouriteMaps.includes(card.dataset.mapId);
    card.classList.toggle('favourite', favourite);
    card.hidden = (mapCategory === 'Favourites' && !favourite) || !mapTitle(card.dataset.mapId).toLowerCase().includes(query);
  }
  document.getElementById('map-category').textContent = mapCategory;
  const sandboxCount = document.querySelector('[data-category="Sandbox"] small');
  if (sandboxCount) sandboxCount.textContent = mapCards.length;
  document.getElementById('map-favourite-count').textContent = favouriteMaps.length;
}
async function startChosenMap() {
  const starting = !isGameStarted();
  if (starting && !mapReady) return;
  const multiplayerStart = starting && document.getElementById('map-players').value === 'multi';
  document.getElementById('map-selector-status').textContent = 'Loading ' + mapTitle(chosenMap) + '…';
  if (starting && !multiplayerStart) enterGame(); // first, so the orientation lock still has the tap gesture
  await switchSandboxMap(chosenMap);
  if (starting) closeMapSelector();
  if (multiplayerStart) {
    // The room is created or joined in the existing multiplayer panel.
    document.getElementById('menu-multiplayer')?.click();
    setMultiplayerMode('private');
  }
}
function closeMapSelector() {
  if (!mapSelector) return;
  mapSelector.classList.add('map-selector-hidden');
  mapSelector.setAttribute('aria-hidden', 'true');
}
document.getElementById('map-select-open')?.addEventListener('click', openMapSelector);
document.getElementById('map-selector-close')?.addEventListener('click', closeMapSelector);
function bindMapCard(card) {
  card.addEventListener('click', () => chooseMap(card.dataset.mapId));
  card.addEventListener('dblclick', startChosenMap);
  // Right-click, or long-press on touch, adds and removes a favourite.
  card.addEventListener('contextmenu', event => {
    event.preventDefault();
    const id = card.dataset.mapId;
    favouriteMaps = favouriteMaps.includes(id) ? favouriteMaps.filter(other => other !== id) : [...favouriteMaps, id];
    try { localStorage.setItem('gmod-favourite-maps', JSON.stringify(favouriteMaps)); } catch (_) {}
    filterMaps();
  });
}
for (const card of mapCards) bindMapCard(card);
for (const button of document.querySelectorAll('[data-category]')) button.addEventListener('click', () => {
  mapCategory = button.dataset.category;
  for (const other of document.querySelectorAll('[data-category]')) other.classList.toggle('active', other === button);
  filterMaps();
});
document.getElementById('map-search')?.addEventListener('input', filterMaps);
document.getElementById('map-start')?.addEventListener('click', startChosenMap);
filterMaps();
addEventListener('keydown', event => {
  if (event.code === 'Escape' && mapSelector && !mapSelector.classList.contains('map-selector-hidden')) closeMapSelector();
});

setStartupStatus('LOADING MAP FILES…');
loadFlatgrassMap(scene, { renderer })
  .then((result) => {
    mapData = result;
    mapData.id = 'flatgrass';
    applyGModVisualEffects(mapData.visual);

    player.position.copy(mapData.spawn.position);

    yaw = mapData.spawn.yaw;
    cameraYaw = yaw;
    cameraPitch = pitch;
    player.rotation.set(0, yaw, 0);

    verticalVelocity = 0;
    grounded = true;

    // The sandbox is playable as soon as the map is ready.
    // Ragdoll WASM initialization must not block the PLAY button,
    // especially on slower mobile devices.
    mapReady = true;
    setStartupStatus('WORLD READY — ENTER THE SANDBOX', true);

    console.info('Flatgrass map loaded!');
    console.info('Spawn:', mapData.spawn.position);
    console.info('Yaw:', mapData.spawn.yaw);
    console.info(
      'Collision meshes:',
      mapData.collisionMeshes.length
    );

    finishLoading();

    // Initialize optional death-ragdoll physics in the background.
    initializeRagdollPhysics().catch((physicsError) => {
      ragdollWorld = null;
      console.error('Ragdoll physics could not initialize:', physicsError);
    });
  })
  .catch((error) => {
    mapError = error.message || String(error);
    setStartupStatus('WORLD FAILED: ' + mapError, false);

    console.error('Flatgrass map failed:', error);

    finishLoading();
  });

// =====================================
// KEYBOARD
// =====================================

const keys = new Set();

addEventListener('keydown', (event) => {
  keys.add(event.code);
  if (event.code === 'KeyQ') spawnPhysgunProp();
  if (event.code === 'KeyR' && activeWeapon === 'physgun') unfreezeAimedPhysgunProp();
  if (event.code === 'Digit1' || event.code === 'Numpad1') selectWeapon('physgun');
  if (event.code === 'Digit2' || event.code === 'Numpad2') selectWeapon('hands');
  if (event.code === 'Escape' && weaponSelector?.classList.contains('open')) toggleWeaponSelector(false);

  if (event.code === 'Space') {
    event.preventDefault();
    if (isDead) respawnPlayer();
  }
});

addEventListener('keyup', (event) => {
  keys.delete(event.code);
});

// =====================================
// DESKTOP MOUSE LOOK
// =====================================

renderer.domElement.addEventListener('click', () => {
  if (matchMedia('(pointer:fine)').matches) {
    renderer.domElement.requestPointerLock?.();
  }
});

addEventListener('mousemove', (event) => {
  if (document.pointerLockElement === renderer.domElement) {
    yaw -= event.movementX * 0.002;
    pitch -= event.movementY * 0.002;
  }
  if (keys.has('KeyE') && heldPhysgunProp) {
    rotateHeldPhysgunProp(event.movementX, event.movementY);
  }
});

// =====================================
// MOBILE LOOK
// =====================================

let lookPointer = null;
let lastLookX = 0;
let lastLookY = 0;

const lookPad = document.getElementById('look-pad');

if (lookPad) {
  lookPad.addEventListener('pointerdown', (event) => {
    lookPointer = event.pointerId;

    lastLookX = event.clientX;
    lastLookY = event.clientY;

    lookPad.setPointerCapture(event.pointerId);
  });

  lookPad.addEventListener('pointermove', (event) => {
    if (event.pointerId !== lookPointer) return;

    const deltaX = event.clientX - lastLookX;
    const deltaY = event.clientY - lastLookY;
    if (physgunMobileRotate && heldPhysgunProp) {
      rotateHeldPhysgunProp(deltaX, deltaY);
    } else {
      yaw -= deltaX * 0.006;
      pitch -= deltaY * 0.006;
    }

    lastLookX = event.clientX;
    lastLookY = event.clientY;
  });

  function releaseLook(event) {
    if (event.pointerId === lookPointer) {
      lookPointer = null;
    }
  }

  lookPad.addEventListener('pointerup', releaseLook);
  lookPad.addEventListener('pointercancel', releaseLook);
}

// =====================================
// MOBILE JOYSTICK + RUN BUTTON
// =====================================

const movePad = document.getElementById('move-pad');
const stick = document.getElementById('stick');

let movePointer = null;
let touchSprinting = false;
let sprintPointer = null;

if (movePad && stick) {
  // The run image is visual only and sits behind the moving joystick layer.
  // Touches pass through to the larger move pad so movement never gets blocked.
  const runButton = document.createElement('div');
  runButton.id = 'run-button';
  runButton.setAttribute('aria-hidden', 'true');

  const runIcon = document.createElement('img');
  runIcon.src = './public/run-icon.png';
  runIcon.alt = '';
  runIcon.draggable = false;
  runButton.appendChild(runIcon);
  movePad.appendChild(runButton);

  const RUN_HOLD_RADIUS = 36;

  movePad.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    if (movePointer !== null) return;

    movePointer = event.pointerId;
    // Pointer capture is helpful, but must never prevent movement if the
    // mobile browser refuses capture for a touch pointer.
    try {
      movePad.setPointerCapture(event.pointerId);
    } catch (error) {
      console.warn('Joystick pointer capture unavailable; using window tracking.', error);
    }

    const rect = movePad.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const startDistance = Math.hypot(
      event.clientX - centerX,
      event.clientY - centerY
    );

    // Touching the run icon starts sprint. Sprint stays latched to this
    // same finger while it drags the joystick, until that finger is lifted.
    if (startDistance <= RUN_HOLD_RADIUS) {
      sprintPointer = event.pointerId;
      touchSprinting = true;
      runButton.classList.add('is-held');
    }

    updateStick(event);
  });

  movePad.addEventListener('contextmenu', (event) => event.preventDefault());
}

// Track the active joystick finger globally. This is reliable on mobile
// browsers even if pointer capture is lost or retargeted during a drag.
addEventListener('pointermove', (event) => {
  if (event.pointerId === movePointer) {
    event.preventDefault();
    updateStick(event);
  }
}, { passive: false });

function stopTouchSprint() {
  touchSprinting = false;
  sprintPointer = null;
  document.getElementById('run-button')?.classList.remove('is-held');
}

addEventListener('blur', stopTouchSprint);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopTouchSprint();
});

// =====================================
// JOYSTICK MOVEMENT
// =====================================

function updateStick(event) {
  const rect = movePad.getBoundingClientRect();

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  let dx = event.clientX - cx;
  let dy = event.clientY - cy;

  const length = Math.hypot(dx, dy);
  const max = 39;

  if (length > max) {
    dx = (dx / length) * max;
    dy = (dy / length) * max;
  }

  stick.style.transform = `translate(${dx}px, ${dy}px)`;

  moveX = dx / max;
  moveY = -dy / max;
}

function releaseMove(event) {
  if (event.pointerId !== movePointer) return;

  movePointer = null;
  moveX = 0;
  moveY = 0;

  if (stick) stick.style.transform = '';

  if (event.pointerId === sprintPointer) {
    touchSprinting = false;
    sprintPointer = null;
    document.getElementById('run-button')?.classList.remove('is-held');
  }
}

addEventListener('pointerup', releaseMove);
addEventListener('pointercancel', releaseMove);

// =====================================
// JUMP
// =====================================

function respawnPlayer() {
  if (!isDead || !mapReady || !mapData) return;

  isDead = false;
  stopPlayerRagdoll();
  health = 100;
  updateHealthHud();

  player.position.copy(mapData.spawn.position);
  yaw = mapData.spawn.yaw;
  cameraYaw = yaw;
  cameraPitch = pitch;
  // Clear all pitch/roll left by the ragdoll before restoring spawn yaw.
  player.rotation.set(0, yaw, 0);
  player.quaternion.normalize();

  verticalVelocity = 0;
  grounded = true;
  flyMode = false;
  flyAscend = false;
  airborneStartY = null;
  moveX = 0;
  moveY = 0;
  touchSprinting = false;
  keys.clear();
  landingPlaying = false;

  if (characterMixer) {
    characterMixer.stopAllAction();
    for (const action of Object.values(characterActions)) {
      action.reset();
    }
  }
  currentCharacterAction = null;
  landingPlaying = false;
  if (characterActions.idle) {
    playCharacterAnimation('idle');
  }

  console.info('Player respawned — rotation and animation reset.');
}

function jump() {
  if (isDead) {
    respawnPlayer();
    return;
  }

  if (mapReady && grounded) {
    airborneStartY = player.position.y;
    verticalVelocity = JUMP_POWER;
    grounded = false;
    landingPlaying = false;
  }
}

const flyToggleButton = document.getElementById('fly-toggle');
const jumpButton = document.getElementById('jump');

function updateFlyButton() {
  if (!flyToggleButton) return;
  flyToggleButton.classList.toggle('is-active', flyMode);
  flyToggleButton.setAttribute('aria-pressed', String(flyMode));
  flyToggleButton.setAttribute('aria-label', flyMode
    ? 'Disable flying'
    : 'Enable flying');
  flyToggleButton.title = flyMode
    ? 'Flying enabled — hold JUMP to rise, use Ctrl to descend'
    : 'Enable flying';
}

flyToggleButton?.addEventListener('click', () => {
  if (isDead || !mapReady) return;
  flyMode = !flyMode;
  verticalVelocity = 0;
  airborneStartY = null;
  grounded = false;
  updateFlyButton();
});
updateFlyButton();

jumpButton?.addEventListener('pointerup', () => { flyAscend = false; });
jumpButton?.addEventListener('pointercancel', () => { flyAscend = false; });
jumpButton?.addEventListener('lostpointercapture', () => { flyAscend = false; });

document.getElementById('jump')?.addEventListener(
  'pointerdown',
  (event) => {
    event.preventDefault();
    if (flyMode) { flyAscend = true; return; }
    jump();
  }
);

// =====================================
// CAMERA TOGGLE
// =====================================

const cameraButton =
  document.getElementById('camera-toggle') ||
  document.getElementById('view');

function updateCameraButton() {
  if (!cameraButton) return;

  cameraButton.setAttribute(
    'aria-label',
    cameraMode === 'first'
      ? 'Switch to third-person view'
      : 'Switch to first-person view'
  );

  cameraButton.title =
    cameraMode === 'first'
      ? 'Switch to third-person view'
      : 'Switch to first-person view';
}

if (cameraButton) {
  cameraButton.addEventListener('click', () => {
    cameraMode =
      cameraMode === 'first' ? 'third' : 'first';

    updateCameraButton();
  });

  updateCameraButton();
}

// =====================================
// GAME LOOP
// =====================================

const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.033);

  let landedThisFrame = false;

  const forwardInput =
    (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
    (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) +
    moveY;

  const strafeInput =
    (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
    (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) +
    moveX;

  const inputLength = Math.hypot(
    forwardInput,
    strafeInput
  );

  const forward = inputLength > 1
    ? forwardInput / inputLength
    : forwardInput;

  const strafe = inputLength > 1
    ? strafeInput / inputLength
    : strafeInput;

  const isMoving = isGameStarted() && mapReady && inputLength > 0.08;

  const isRunning =
    touchSprinting ||
    keys.has('ShiftLeft') ||
    keys.has('ShiftRight');

  const speed = isRunning ? 11.43 : 5.5; // 25.6 mph sprint, including while airborne, if 1 game unit = 1 meter

  // =====================================
  // MOVEMENT AND COLLISION
  // =====================================

  if (isGameStarted() && !isDead && mapReady && mapData) {
    const wasGrounded = grounded;
    const previousFeetY = player.position.y;

    let dx = (
      -Math.sin(yaw) * forward +
      Math.cos(yaw) * strafe
    ) * speed * dt;

    let dz = (
      -Math.cos(yaw) * forward -
      Math.sin(yaw) * strafe
    ) * speed * dt;

    [dx, dz] = mapData.slide(
      player.position,
      dx,
      dz
    );

    player.position.x += dx;
    player.position.z += dz;

    if (cameraMode === 'third') {
      player.rotation.y = yaw;
    }

    if (keys.has('Space')) {
      jump();
    }

    if (flyMode) {
      const verticalInput =
        ((flyAscend || keys.has('Space')) ? 1 : 0) -
        ((keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyC')) ? 1 : 0);
      verticalVelocity = verticalInput * 8;
      player.position.y += verticalVelocity * dt;
      grounded = false;
      airborneStartY = null;
    } else {
      // Gravity.
      verticalVelocity -= GRAVITY * dt;
  
      player.position.y += verticalVelocity * dt;
  
      const floorY = mapData.groundHeight(
        player.position.x,
        previousFeetY,
        player.position.z,
        1.0
      );
  
      if (floorY !== null && verticalVelocity <= 0) {
        const crossedFloor =
          previousFeetY >= floorY - 0.1 &&
          player.position.y <= floorY + 0.1;
  
        const smallGroundChange =
          wasGrounded &&
          Math.abs(floorY - previousFeetY) <= MAX_STEP_HEIGHT;
  
        if (crossedFloor || smallGroundChange) {
          player.position.y = floorY;
  
          verticalVelocity = 0;
  
          if (!wasGrounded) {
            landedThisFrame = true;
            const fallDistance = airborneStartY === null
              ? 0
              : Math.max(0, airborneStartY - floorY);
            applyFallDamage(fallDistance);
            airborneStartY = null;
          }
  
          grounded = true;
        } else {
          if (wasGrounded && airborneStartY === null) {
            airborneStartY = previousFeetY;
          }
          grounded = false;
        }
      } else {
        if (wasGrounded && airborneStartY === null) {
          airborneStartY = previousFeetY;
        }
        grounded = false;
      }
    }
  }

  // Step the physical death body and make the character follow it.
  if (ragdollWorld) {
    if (ragdoll) {
      // Smaller steps keep the joints tight.
      ragdollWorld.timestep = dt / 2;
      for (let i = 0; i < 2; i++) { ragdoll.step(dt / 2); ragdollWorld.step(); }
    } else {
      ragdollWorld.timestep = dt;
      ragdollWorld.step();
    }
    if (mapData) {
      const solid = [player.position, ...citizens.map((n) => n.group.position)];
      for (const npc of citizens) updateNpc(npc, dt, mapData, solid, physgunProps.filter((prop) => prop !== heldPhysgunProp));
    }
    for (const prop of physgunProps) {
      const p = prop.body.translation();
      const q = prop.body.rotation();
      prop.mesh.position.set(p.x, p.y, p.z);
      prop.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
  }

  updateAddonNpcAI(dt);
  updateMultiplayer(dt);

  if (isDead && ragdollWorld && ragdollBody) {
    const position = ragdollBody.translation();
    const rotation = ragdollBody.rotation();

    const bodyRotation = new THREE.Quaternion(
      rotation.x,
      rotation.y,
      rotation.z,
      rotation.w
    );
    // The player origin is at the feet. Rotate the pivot offset too,
    // otherwise a tumbling body swings its feet through the floor.
    const pivotOffset = new THREE.Vector3(
      0,
      RAGDOLL_PIVOT_HEIGHT,
      0
    ).applyQuaternion(bodyRotation);

    player.position.set(
      position.x - pivotOffset.x,
      position.y - pivotOffset.y,
      position.z - pivotOffset.z
    );
    player.quaternion.copy(bodyRotation);
  }

  // =====================================
  // ANIMATIONS
  // =====================================

  if (isDead) {
    if (!ragdoll && characterActions.death) playCharacterAnimation('death');
  } else if (landedThisFrame && characterActions.land && !flyMode) {
    landingPlaying = true;
    playCharacterAnimation(activeWeapon === 'physgun' && characterActions.gunLand ? 'gunLand' : 'land');
  }

  // Crouch is visual only: movement speed, collision and camera are unchanged.
  // While flying, the same keys mean "descend".
  const isCrouching = !flyMode &&
    (keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight'));
  // Moving or crouching cuts a landing short so the legs never slide.
  if (landingPlaying && (isMoving || isCrouching || !grounded)) landingPlaying = false;

  // Two-handed set while the gravity gun is out, the normal set otherwise.
  const holdingGun = activeWeapon === 'physgun' && Boolean(characterActions.gunIdle);
  const held = (name) => {
    const armed = 'gun' + name[0].toUpperCase() + name.slice(1);
    return holdingGun && characterActions[armed] ? armed : name;
  };

  if (!isDead && !landingPlaying) {
    // Shared animations have one cycle per 45 degrees; models with their own
    // clips only have the plain walk/run.
    const direction = ['', '_fr', '_r', '_br', '_b', '_bl', '_l', '_fl'][
      (Math.round(Math.atan2(strafe, forward) / (Math.PI / 4)) + 8) % 8
    ];
    const directional = (name) => {
      const base = held(name);
      return characterActions[base + direction] ? base + direction : base;
    };
    if (!grounded) {
      playCharacterAnimation(held('jump'));
    } else if (isCrouching && characterActions.crouchIdle) {
      playCharacterAnimation(isMoving ? directional('crouchWalk') : held('crouchIdle'));
    } else if (isMoving && isRunning) {
      // Slightly increase the cycle rate for sprinting so the legs do not
      // look like they are moving at ordinary walking cadence.
      playCharacterAnimation(
        directional(characterActions.run ? 'run' : 'walk'),
        1.3
      );
    } else if (isMoving) {
      playCharacterAnimation(directional('walk'), 1);
    } else {
      playCharacterAnimation(held('idle'));
    }
  }

  if (characterMixer && !ragdoll) {
    characterMixer.update(dt);
  }

  // Procedural idle/equip movement for the GMod Physics Gun.
  animateGravityGun(dt);
  updateAddonWeapon(dt);
  updatePhysgun(dt);

  if (ragdoll) {
    // The player origin follows the body so the camera stays with it.
    const hips = ragdoll.pelvis;
    const floor = mapData.groundHeight(hips.x, hips.y + 1, hips.z, 2);
    player.position.set(hips.x, floor ?? hips.y - RAGDOLL_PIVOT_HEIGHT, hips.z);
    player.updateWorldMatrix(true, true);
    ragdoll.sync();
  } else if (dt > 0) {
    playerVelocity.subVectors(player.position, lastPlayerPosition).divideScalar(dt);
    lastPlayerPosition.copy(player.position);
  }

  // =====================================
  // CAMERA
  // =====================================

  pitch = THREE.MathUtils.clamp(
    pitch,
    -1.25,
    1.25
  );

  // Smoothly catch up to the player's look input (including wrap-around).
  const yawDifference = Math.atan2(
    Math.sin(yaw - cameraYaw),
    Math.cos(yaw - cameraYaw)
  );
  const lookBlend = 1 - Math.exp(-LOOK_SMOOTHING * dt);
  cameraYaw += yawDifference * lookBlend;
  cameraPitch += (pitch - cameraPitch) * lookBlend;

  updateCameraMode(camera, {
    mode: cameraMode,
    feet: player.position,
    yaw: cameraYaw,
    pitch: cameraPitch,
    eyeHeight: 1.65,
    distance: 3.2,
    body: characterBody
  });

  // Shadows follow the player; the sky stays centred on the camera.
  updateShaders(performance.now() / 1000, sun, player.position);
  classicSky.position.copy(camera.position);

  // The menu covers the whole screen, so there is nothing to see behind it.
  if (isGameStarted()) {
    renderer.render(scene, camera);
  }
}

animate();

// =====================================
// RESIZE
// =====================================

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;

  camera.updateProjectionMatrix();

  renderer.setSize(innerWidth, innerHeight);
});

// =====================================
// DEBUG DISPLAY
// =====================================

const dbg = document.createElement('div');

dbg.style.cssText =
  'position:fixed;top:8px;left:8px;z-index:4;' +
  'padding:6px 8px;background:rgba(0,0,0,.6);' +
  'color:#fff;font:12px monospace;' +
  'pointer-events:none;white-space:pre';

document.body.appendChild(dbg);

setInterval(() => {
  dbg.textContent =
    `map ${mapReady ? 'ready' : mapError ? 'ERROR' : 'loading'}\n` +
    (mapError ? `${mapError}\n` : '') +
    `grounded ${grounded}\n` +
    `animation ${currentCharacterAction?.getClip().name || 'none'}\n` +
    `moveX ${moveX.toFixed(2)}  moveY ${moveY.toFixed(2)}\n` +
    `yaw ${yaw.toFixed(2)}\n` +
    `x ${player.position.x.toFixed(2)}  ` +
    `y ${player.position.y.toFixed(2)}  ` +
    `z ${player.position.z.toFixed(2)}`;
}, 250);

restoreAddonWeapons().catch(error=>console.warn('Could not restore addon weapons:',error));

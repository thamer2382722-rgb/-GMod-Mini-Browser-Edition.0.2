import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  integrateCharacter,
  updateCameraMode
} from './character-loader.js';

// Temporary facing test: add ?turn=90 (or 0, 180, 270) to the game's address.
const turnDegrees = parseFloat(
  new URLSearchParams(location.search).get('turn') ?? '0'
) || 0;
const characterTurn = (turnDegrees * Math.PI) / 180;

// =====================================
// SCENE
// =====================================

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x91c4ed);
scene.fog = new THREE.Fog(0x91c4ed, 65, 180);

const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.1,
  300
);
camera.rotation.order = 'YXZ';

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance'
});

renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

document.body.appendChild(renderer.domElement);

// =====================================
// LIGHTING
// =====================================

scene.add(new THREE.HemisphereLight(0xd9edff, 0x65744b, 2));

const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-25, 45, 20);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -55;
sun.shadow.camera.right = 55;
sun.shadow.camera.top = 55;
sun.shadow.camera.bottom = -55;
scene.add(sun);

// =====================================
// WORLD
// =====================================

const mat = (color, roughness = 1) =>
  new THREE.MeshStandardMaterial({ color, roughness });

const grassMat = mat(0x638d45);
const concreteMat = mat(0x9b9b94);
const brickMat = mat(0x95624e);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(180, 180),
  grassMat
);

floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

function box(x, y, z, sx, sy, sz, material) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(sx, sy, sz),
    material
  );

  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);

  return mesh;
}

// Flatgrass-inspired blockout
box(0, 0.5, -24, 14, 1, 10, concreteMat);
box(-17, 1.5, -12, 10, 3, 10, brickMat);
box(18, 1.5, -17, 12, 3, 8, concreteMat);
box(0, 0.3, 18, 24, 0.6, 3, concreteMat);

// Water
const water = new THREE.Mesh(
  new THREE.PlaneGeometry(18, 12),
  new THREE.MeshStandardMaterial({
    color: 0x347fa7,
    transparent: true,
    opacity: 0.78,
    roughness: 0.25
  })
);

water.rotation.x = -Math.PI / 2;
water.position.set(28, 0.04, 18);
scene.add(water);

// Spawn pad
const spawnPad = new THREE.Mesh(
  new THREE.CylinderGeometry(2.5, 2.5, 0.18, 32),
  mat(0xb9b9b9)
);

spawnPad.position.set(0, 0.09, 7);
spawnPad.receiveShadow = true;
scene.add(spawnPad);

// Props
const props = [];

for (let i = 0; i < 9; i++) {
  const size = 0.8 + (i % 3) * 0.25;

  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size, size, size),
    mat([0xb66b45, 0x7897b4, 0xb7a45c][i % 3])
  );

  mesh.position.set(
    -7 + (i % 3) * 2.2,
    2.5 + Math.floor(i / 3) * 1.5,
    -2 - Math.floor(i / 3) * 2.2
  );

  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);

  props.push({
    mesh,
    vy: 0,
    half: size / 2
  });
}

// =====================================
// PLAYER
// =====================================

const player = new THREE.Group();
player.position.set(0, 0, 7);
scene.add(player);

const placeholder = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.38, 0.9, 4, 8),
  mat(0x405e8c)
);

placeholder.position.y = 0.95;
placeholder.castShadow = true;
player.add(placeholder);

let characterBody = placeholder;

// =====================================
// ANIMATIONS
// =====================================

let characterMixer = null;
let characterActions = {};
let currentCharacterAction = null;

function findAnimation(clips, keywords) {
  return clips.find((clip) => {
    const name = clip.name.toLowerCase().replace(/[^a-z0-9]/g, '');

    return keywords.some((keyword) => name.includes(keyword));
  });
}

function playCharacterAnimation(name) {
  const nextAction = characterActions[name] || null;

  if (nextAction === currentCharacterAction) return;

  if (currentCharacterAction) {
    currentCharacterAction.fadeOut(0.18);
  }

  currentCharacterAction = nextAction;

  if (currentCharacterAction) {
    currentCharacterAction.reset();
    currentCharacterAction.setEffectiveTimeScale(1);
    currentCharacterAction.setEffectiveWeight(1);
    currentCharacterAction.fadeIn(0.18);
    currentCharacterAction.play();
  }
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

// Safety timeout
loadingTimeout = setTimeout(finishLoading, 10000);

// Start gameplay immediately
finishLoading();

// =====================================
// LOAD CHARACTER IN BACKGROUND
// =====================================

const gltfLoader = new GLTFLoader();

gltfLoader.load(
  './public/models/character_rigged.glb',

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

      result.holder.traverse((object) => {
        if (object.isMesh) {
          object.castShadow = true;
          object.receiveShadow = true;
        }
      });

      characterMixer = new THREE.AnimationMixer(gltf.scene);

      const clips = gltf.animations || [];

      const walkClip = findAnimation(clips, ['walk']);
      const runClip = findAnimation(clips, ['run']);
      const jumpClip = findAnimation(clips, ['jump']);
      const idleClip = findAnimation(clips, ['idle', 'stand']);

      if (walkClip) {
        characterActions.walk = characterMixer.clipAction(walkClip);
      }

      if (runClip) {
        characterActions.run = characterMixer.clipAction(runClip);
      }

      if (jumpClip) {
        characterActions.jump = characterMixer.clipAction(jumpClip);
      }

      if (idleClip) {
        characterActions.idle = characterMixer.clipAction(idleClip);
      }

      console.info(
        'Character loaded. Animations:',
        clips.map((clip) => clip.name)
      );

      console.info(
        'Available actions:',
        Object.keys(characterActions)
      );

    } catch (error) {
      console.error('Character setup failed:', error);
    }
  },

  undefined,

  (error) => {
    console.error('Could not load character_rigged.glb:', error);
  }
);

// =====================================
// CONTROLS
// =====================================

const keys = new Set();

addEventListener('keydown', (event) => {
  keys.add(event.code);

  if (event.code === 'Space') {
    event.preventDefault();
  }
});

addEventListener('keyup', (event) => {
  keys.delete(event.code);
});

let yaw = 0;
let pitch = 0;
let verticalVelocity = 0;
let grounded = true;

let moveX = 0;
let moveY = 0;

let lookPointer = null;
let lastLookX = 0;
let lastLookY = 0;

let cameraMode = 'third';

// Desktop mouse look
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
});

// Mobile look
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

    yaw -= (event.clientX - lastLookX) * 0.006;
    pitch -= (event.clientY - lastLookY) * 0.006;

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

// Mobile joystick
const movePad = document.getElementById('move-pad');
const stick = document.getElementById('stick');

let movePointer = null;

if (movePad && stick) {
  movePad.addEventListener('pointerdown', (event) => {
    movePointer = event.pointerId;
    movePad.setPointerCapture(event.pointerId);
    updateStick(event);
  });

  movePad.addEventListener('pointermove', (event) => {
    if (event.pointerId === movePointer) {
      updateStick(event);
    }
  });
}

function updateStick(event) {
  const rect = movePad.getBoundingClientRect();

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  let dx = event.clientX - cx;
  let dy = event.clientY - cy;

  const length = Math.hypot(dx, dy);
  const max = 43;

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
  stick.style.transform = '';
}

if (movePad) {
  movePad.addEventListener('pointerup', releaseMove);
  movePad.addEventListener('pointercancel', releaseMove);
}

// =====================================
// JUMP
// =====================================

function jump() {
  if (grounded) {
    verticalVelocity = 7.2;
    grounded = false;
  }
}

document.getElementById('jump')?.addEventListener(
  'pointerdown',
  jump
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
    cameraMode = cameraMode === 'first' ? 'third' : 'first';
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

  const forwardInput =
    (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
    (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) +
    moveY;

  const strafeInput =
    (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
    (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) +
    moveX;

  const inputLength = Math.hypot(forwardInput, strafeInput);

  const forward = inputLength > 1
    ? forwardInput / inputLength
    : forwardInput;

  const strafe = inputLength > 1
    ? strafeInput / inputLength
    : strafeInput;

  const isMoving = inputLength > 0.08;

  const isRunning =
    keys.has('ShiftLeft') || keys.has('ShiftRight');

  const speed = isRunning ? 8 : 5.5;

  // Movement
  player.position.x += (
    -Math.sin(yaw) * forward +
    Math.cos(yaw) * strafe
  ) * speed * dt;

  player.position.z += (
    -Math.cos(yaw) * forward -
    Math.sin(yaw) * strafe
  ) * speed * dt;

  // Character direction
  if (cameraMode === 'third') {
    player.rotation.y = yaw;
  }

  // Keyboard jump
  if (keys.has('Space')) {
    jump();
  }

  // Gravity
  verticalVelocity -= 19 * dt;
  player.position.y += verticalVelocity * dt;

  if (player.position.y <= 0) {
    player.position.y = 0;
    verticalVelocity = 0;
    grounded = true;
  }

  // Animation selection
  if (!grounded) {
    playCharacterAnimation('jump');
  } else if (isMoving && isRunning) {
    playCharacterAnimation(
      characterActions.run ? 'run' : 'walk'
    );
  } else if (isMoving) {
    playCharacterAnimation('walk');
  } else {
    playCharacterAnimation('idle');
  }

  // Animation update
  if (characterMixer) {
    characterMixer.update(dt);
  }

  pitch = THREE.MathUtils.clamp(pitch, -1.25, 1.25);

  // Camera
  updateCameraMode(camera, {
    mode: cameraMode,
    feet: player.position,
    yaw,
    pitch,
    eyeHeight: 1.65,
    distance: 3.2,
    body: characterBody
  });

  // Prop gravity
  for (const prop of props) {
    prop.vy -= 12 * dt;
    prop.mesh.position.y += prop.vy * dt;

    if (prop.mesh.position.y - prop.half < 0.02) {
      prop.mesh.position.y = prop.half + 0.02;
      prop.vy = 0;
    }
  }

  renderer.render(scene, camera);
}

animate();

// =====================================
// RESIZE
// =====================================

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}); // TEMP DEBUG - delete later
const dbg = document.createElement('div');
dbg.style.cssText =
  'position:fixed;top:8px;left:8px;z-index:9999;padding:6px 8px;' +
  'background:rgba(0,0,0,.6);color:#fff;font:12px monospace;' +
  'pointer-events:none;white-space:pre';
document.body.appendChild(dbg);

setInterval(() => {
  dbg.textContent =
    `moveX ${moveX.toFixed(2)}  moveY ${moveY.toFixed(2)}\n` +
    `yaw ${yaw.toFixed(2)}\n` +
    `x ${player.position.x.toFixed(2)}  z ${player.position.z.toFixed(2)}`;
}, 100);

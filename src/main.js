
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  integrateCharacter,
  updateCameraMode
} from './character-loader.js';
import { loadFlatgrassMap } from './map-loader.js';

// =====================================
// SETTINGS
// =====================================

const turnDegrees = parseFloat(
  new URLSearchParams(location.search).get('turn') ?? '0'
) || 0;

const characterTurn = (turnDegrees * Math.PI) / 180;

// =====================================
// SCENE
// =====================================

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x91c4ed);
scene.fog = new THREE.Fog(0x91c4ed, 450, 1100);

const camera = new THREE.PerspectiveCamera(
  75,
  innerWidth / innerHeight,
  0.1,
  1200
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

scene.add(
  new THREE.HemisphereLight(0xd9edff, 0x65744b, 2)
);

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
// PLAYER
// =====================================

const player = new THREE.Group();

player.position.set(0, 13.03, 0);
scene.add(player);

const placeholder = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.38, 0.9, 4, 8),
  new THREE.MeshStandardMaterial({ color: 0x405e8c })
);

placeholder.position.y = 0.95;
placeholder.castShadow = true;
player.add(placeholder);

let characterBody = placeholder;

// =====================================
// GAME STATE
// =====================================

let yaw = 0;
let pitch = 0;

let verticalVelocity = 0;
let grounded = false;

let moveX = 0;
let moveY = 0;

let cameraMode = 'third';

let mapData = null;
let mapReady = false;
let mapError = null;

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
// LOAD CHARACTER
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

      console.info('Character loaded:', clips.map((clip) => clip.name));
      console.info('Available actions:', Object.keys(characterActions));

    } catch (error) {
      console.error('Character setup failed:', error);
    }
  },

  undefined,

  (error) => {
    console.error('Could not load character:', error);
  }
);

// =====================================
// LOAD FLATGRASS MAP
// =====================================

loadFlatgrassMap(scene, { renderer })
  .then((result) => {
    mapData = result;

    // Use the actual BSP spawn position.
    player.position.copy(mapData.spawn.position);

    yaw = mapData.spawn.yaw;
    player.rotation.y = yaw;

    verticalVelocity = 0;
    grounded = true;

    mapReady = true;

    console.info('Flatgrass map loaded!');
    console.info('Spawn:', mapData.spawn.position);
    console.info('Yaw:', mapData.spawn.yaw);
    console.info('Collision meshes:', mapData.collisionMeshes.length);

    finishLoading();
  })
  .catch((error) => {
    mapError = error.message || String(error);

    console.error('Flatgrass map failed to load:', error);

    finishLoading();
  });

// =====================================
// KEYBOARD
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

// =====================================
// MOBILE JOYSTICK + RUN BUTTON
// =====================================

const movePad = document.getElementById('move-pad');
const stick = document.getElementById('stick');

let movePointer = null;
let touchSprinting = false;
let sprintPointer = null;

if (movePad && stick) {

  // Create the running icon in the center of the joystick.
  const runButton = document.createElement('button');

  runButton.id = 'run-button';
  runButton.type = 'button';
const runIcon = document.createElement('img');
runIcon.src = './public/run-icon.png';
runIcon.alt = '';
runIcon.draggable = false;
runIcon.style.width = '100%';
runIcon.style.height = '100%';
runIcon.style.objectFit = 'contain';
runIcon.style.pointerEvents = 'none';
runButton.appendChild(runIcon);
  runButton.setAttribute('aria-label', 'Hold to sprint');
  runButton.title = 'Hold to sprint';

  movePad.appendChild(runButton);

  // Holding the icon activates sprint.
  runButton.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();

    sprintPointer = event.pointerId;
    touchSprinting = true;

    runButton.setPointerCapture(event.pointerId);
  });

  // Releasing the icon stops sprinting.
  function releaseSprint(event) {
    event.stopPropagation();

    if (event.pointerId !== sprintPointer) return;

    sprintPointer = null;
    touchSprinting = false;
  }

  runButton.addEventListener('pointerup', releaseSprint);
  runButton.addEventListener('pointercancel', releaseSprint);
  runButton.addEventListener('lostpointercapture', releaseSprint);

  runButton.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });

  // Normal joystick movement.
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

// Stop sprinting if the browser loses focus.
function stopTouchSprint() {
  touchSprinting = false;
  sprintPointer = null;
}

addEventListener('blur', stopTouchSprint);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopTouchSprint();
  }
});

function updateStick(event) {
  const rect = movePad.getBoundingClientRect();

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  let dx = event.clientX - cx;
  let dy = event.clientY - cy;

  const length = Math.hypot(dx, dy);
  const max = 49.45;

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

  if (stick) {
    stick.style.transform = '';
  }
}

if (movePad) {
  movePad.addEventListener('pointerup', releaseMove);
  movePad.addEventListener('pointercancel', releaseMove);
}

// =====================================
// JUMP
// =====================================

function jump() {
  if (mapReady && grounded) {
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

const GRAVITY = 19;
const JUMP_POWER = 7.2;
const MAX_STEP_HEIGHT = 0.6;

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

  const isMoving = mapReady && inputLength > 0.08;

  const isRunning =
    touchSprinting ||
    keys.has('ShiftLeft') ||
    keys.has('ShiftRight');

  const speed = isRunning ? 8 : 5.5;

  // =====================================
  // MOVEMENT AND COLLISION
  // =====================================

  if (mapReady && mapData) {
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

    // Prevent walking through walls.
    [dx, dz] = mapData.slide(player.position, dx, dz);

    player.position.x += dx;
    player.position.z += dz;

    if (cameraMode === 'third') {
      player.rotation.y = yaw;
    }

    // Keyboard jump.
    if (keys.has('Space')) {
      jump();
    }

    // Gravity.
    verticalVelocity -= GRAVITY * dt;
    player.position.y += verticalVelocity * dt;

    // Probe from the previous feet height.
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
        grounded = true;
      } else {
        grounded = false;
      }
    } else {
      grounded = false;
    }
  }

  // =====================================
  // ANIMATIONS
  // =====================================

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

  if (characterMixer) {
    characterMixer.update(dt);
  }

  // =====================================
  // CAMERA
  // =====================================

  pitch = THREE.MathUtils.clamp(pitch, -1.25, 1.25);

  updateCameraMode(camera, {
    mode: cameraMode,
    feet: player.position,
    yaw,
    pitch,
    eyeHeight: 1.65,
    distance: 3.2,
    body: characterBody
  });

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
});

// =====================================
// DEBUG DISPLAY
// =====================================

const dbg = document.createElement('div');

dbg.style.cssText =
  'position:fixed;top:8px;left:8px;z-index:9999;padding:6px 8px;' +
  'background:rgba(0,0,0,.6);color:#fff;font:12px monospace;' +
  'pointer-events:none;white-space:pre';

document.body.appendChild(dbg);

setInterval(() => {
  dbg.textContent =
    `map ${mapReady ? 'ready' : mapError ? 'ERROR' : 'loading'}\n` +
    (mapError ? `${mapError}\n` : '') +
    `grounded ${grounded}\n` +
    `moveX ${moveX.toFixed(2)}  moveY ${moveY.toFixed(2)}\n` +
    `yaw ${yaw.toFixed(2)}\n` +
    `x ${player.position.x.toFixed(2)}  ` +
    `y ${player.position.y.toFixed(2)}  ` +
    `z ${player.position.z.toFixed(2)}`;
}, 100);

// TEMP DEBUG - delete later
(() => {
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;top:8px;left:8px;right:8px;z-index:9999;padding:8px;' +
    'background:rgba(0,0,0,.8);color:#fff;font:11px monospace;' +
    'white-space:pre-wrap;pointer-events:none;max-height:70vh;overflow:hidden';
  document.body.appendChild(box);
  const lines = [];
  const log = (t) => { lines.push(t); box.textContent = lines.join('\n'); };

  log('debug v1 is running (this main.js is the new one)');
  addEventListener('error', (e) => log('JS ERROR: ' + e.message));
  addEventListener('unhandledrejection', (e) =>
    log('PROMISE ERROR: ' + ((e.reason && e.reason.message) || e.reason)));

  for (const u of ['./public/maps/flatgrass_visual.glb',
                   './public/maps/flatgrass_collision.glb',
                   './public/maps/flatgrass_spawns.json',
                   './src/map-loader.js']) {
    fetch(u, { cache: 'no-store' })
      .then(async (r) => log(r.status + ' ' + u + ' ' +
        (await r.arrayBuffer()).byteLength + ' bytes'))
      .catch((err) => log('FAIL ' + u + ' ' + err.message));
  }

  document.querySelectorAll('script[type="module"]').forEach((s) => {
    if (!s.src) { log('inline module script (no src)'); return; }
    fetch(s.src, { cache: 'no-store' }).then((r) => r.text()).then((t) =>
      log('deployed ' + s.src + ': has loadFlatgrassMap=' +
        t.includes('loadFlatgrassMap') + ', still has old blockout=' +
        t.includes('box(0, 0.5, -24')));
  });

  setTimeout(() => {
    let old = false, mapFound = false;
    scene.traverse((o) => {
      if (o.geometry && o.geometry.parameters &&
          o.geometry.parameters.width === 180) old = true;
      if (o.material && /FLATGRASS|BRICK/i.test(o.material.name || '')) mapFound = true;
    });
    log('after 5s: old floor in scene=' + old + ', converted map in scene=' + mapFound +
      ', player=(' + player.position.x.toFixed(1) + ', ' +
      player.position.y.toFixed(1) + ', ' + player.position.z.toFixed(1) + ')');
  }, 5000);
})();
  

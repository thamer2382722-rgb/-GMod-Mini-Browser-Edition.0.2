import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/loaders/GLTFLoader.js";

// GMod Mini Browser Edition — Beta v0.1
// Lag issue fixed by Handsomeeditor.

const game = document.getElementById("game");
const loading = document.getElementById("loading");
const cameraToggle = document.getElementById("cameraToggle");
const joystick = document.getElementById("joystick");
const lookArea = document.getElementById("lookArea");
const jumpButton = document.getElementById("jumpButton");

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87ceeb);
scene.fog = new THREE.Fog(0x87ceeb, 80, 250);

const camera = new THREE.PerspectiveCamera(
  75,
  window.innerWidth / window.innerHeight,
  0.1,
  500
);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
game.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xffffff, 0x647c43, 2));

const sunlight = new THREE.DirectionalLight(0xffffff, 2);
sunlight.position.set(30, 60, 20);
sunlight.castShadow = true;
scene.add(sunlight);

// Flatgrass-inspired test map
const grass = new THREE.Mesh(
  new THREE.PlaneGeometry(300, 300),
  new THREE.MeshStandardMaterial({ color: 0x55a844 })
);
grass.rotation.x = -Math.PI / 2;
grass.receiveShadow = true;
scene.add(grass);

// Test buildings and props
function createBox(x, y, z, sx, sy, sz, color) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(sx, sy, sz),
    new THREE.MeshStandardMaterial({ color })
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

createBox(0, 2, -15, 12, 4, 2, 0xb7b7b7);
createBox(-15, 2, 0, 2, 4, 12, 0xb7b7b7);
createBox(15, 2, 0, 2, 4, 12, 0xb7b7b7);
createBox(0, 0.5, 12, 5, 1, 5, 0x888888);
createBox(8, 1, -5, 3, 2, 3, 0x9b6338);

// Player
const player = new THREE.Group();
scene.add(player);

const body = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.4, 0.9, 4, 8),
  new THREE.MeshStandardMaterial({ color: 0x4778bb })
);
body.position.y = 0.85;
body.castShadow = true;
player.add(body);

const head = new THREE.Mesh(
  new THREE.SphereGeometry(0.28, 16, 16),
  new THREE.MeshStandardMaterial({ color: 0xe6b98b })
);
head.position.y = 1.65;
player.add(head);

let characterModel = null;

new GLTFLoader().load(
  "./public/models/character.glb",
  (gltf) => {
    characterModel = gltf.scene;
    characterModel.scale.setScalar(1);
    characterModel.position.y = 0;
    player.add(characterModel);
    body.visible = false;
    head.visible = false;
  },
  undefined,
  () => {
    console.log("Character GLB not found. Using placeholder player.");
  }
);

player.position.set(0, 0, 5);

// Movement state
const keys = {};
let yaw = 0;
let pitch = 0;
let verticalSpeed = 0;
let grounded = true;
let firstPerson = true;
let joystickX = 0;
let joystickY = 0;
let jumpRequested = false;

const clock = new THREE.Clock();

window.addEventListener("keydown", (e) => {
  keys[e.code] = true;
});

window.addEventListener("keyup", (e) => {
  keys[e.code] = false;
});

function jump() {
  if (grounded) {
    verticalSpeed = 8;
    grounded = false;
  }
}

jumpButton.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  jump();
});

cameraToggle.addEventListener("click", () => {
  firstPerson = !firstPerson;
  cameraToggle.textContent = firstPerson
    ? "Switch Camera"
    : "First Person";
  body.visible = !firstPerson && !characterModel;
  head.visible = !firstPerson && !characterModel;
});

// Desktop mouse look
renderer.domElement.addEventListener("click", () => {
  if (window.innerWidth > 700 && renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
});

document.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement === renderer.domElement) {
    yaw -= e.movementX * 0.002;
    pitch -= e.movementY * 0.002;
    pitch = THREE.MathUtils.clamp(pitch, -1.2, 1.2);
  }
});

// Android joystick
let joystickPointer = null;

joystick.addEventListener("pointerdown", (e) => {
  joystickPointer = e.pointerId;
  joystick.setPointerCapture(e.pointerId);
  updateJoystick(e);
});

joystick.addEventListener("pointermove", (e) => {
  if (e.pointerId === joystickPointer) updateJoystick(e);
});

function updateJoystick(e) {
  const rect = joystick.getBoundingClientRect();
  const dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
  const dy = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
  const length = Math.hypot(dx, dy);
  const scale = length > 1 ? 1 / length : 1;
  joystickX = dx * scale;
  joystickY = dy * scale;
}

function releaseJoystick(e) {
  if (e.pointerId === joystickPointer) {
    joystickPointer = null;
    joystickX = 0;
    joystickY = 0;
  }
}

joystick.addEventListener("pointerup", releaseJoystick);
joystick.addEventListener("pointercancel", releaseJoystick);

// Android touch camera
let lookPointer = null;
let lastLookX = 0;
let lastLookY = 0;

lookArea.addEventListener("pointerdown", (e) => {
  lookPointer = e.pointerId;
  lastLookX = e.clientX;
  lastLookY = e.clientY;
  lookArea.setPointerCapture(e.pointerId);
});

lookArea.addEventListener("pointermove", (e) => {
  if (e.pointerId !== lookPointer) return;

  const dx = e.clientX - lastLookX;
  const dy = e.clientY - lastLookY;

  yaw -= dx * 0.006;
  pitch -= dy * 0.006;
  pitch = THREE.MathUtils.clamp(pitch, -1.2, 1.2);

  lastLookX = e.clientX;
  lastLookY = e.clientY;
});

function releaseLook(e) {
  if (e.pointerId === lookPointer) lookPointer = null;
}

lookArea.addEventListener("pointerup", releaseLook);
lookArea.addEventListener("pointercancel", releaseLook);

// Camera placement
function updateCamera() {
  if (firstPerson) {
    camera.position.set(
      player.position.x,
      player.position.y + 1.65,
      player.position.z
    );

    camera.rotation.order = "YXZ";
    camera.rotation.y = yaw;
    camera.rotation.x = pitch;
  } else {
    const distance = 5;
    const height = 2 + Math.sin(pitch) * 2;

    camera.position.set(
      player.position.x + Math.sin(yaw) * distance,
      player.position.y + height,
      player.position.z + Math.cos(yaw) * distance
    );

    camera.lookAt(
      player.position.x,
      player.position.y + 1.3,
      player.position.z
    );
  }
}

// Main game loop
function animate() {
  requestAnimationFrame(animate);

  const delta = Math.min(clock.getDelta(), 0.05);

  let forward = 0;
  let sideways = 0;

  if (keys["KeyW"] || keys["ArrowUp"]) forward += 1;
  if (keys["KeyS"] || keys["ArrowDown"]) forward -= 1;
  if (keys["KeyD"] || keys["ArrowRight"]) sideways += 1;
  if (keys["KeyA"] || keys["ArrowLeft"]) sideways -= 1;

  forward -= joystickY;
  sideways += joystickX;

  const movementLength = Math.hypot(forward, sideways);

  if (movementLength > 1) {
    forward /= movementLength;
    sideways /= movementLength;
  }

  const running = keys["ShiftLeft"] || keys["ShiftRight"];
  const speed = running ? 10 : 6;

  player.position.x += (
    -Math.sin(yaw) * forward +
    Math.cos(yaw) * sideways
  ) * speed * delta;

  player.position.z += (
    -Math.cos(yaw) * forward -
    Math.sin(yaw) * sideways
  ) * speed * delta;

  player.rotation.y = yaw;

  if (keys["Space"]) {
    jump();
    keys["Space"] = false;
  }

  verticalSpeed -= 20 * delta;
  player.position.y += verticalSpeed * delta;

  if (player.position.y <= 0) {
    player.position.y = 0;
    verticalSpeed = 0;
    grounded = true;
  }

  // Keep player inside the test map
  player.position.x = THREE.MathUtils.clamp(player.position.x, -140, 140);
  player.position.z = THREE.MathUtils.clamp(player.position.z, -140, 140);

  updateCamera();
  renderer.render(scene, camera);
}

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();

setTimeout(() => {
  loading.style.display = "none";
}, 1200);

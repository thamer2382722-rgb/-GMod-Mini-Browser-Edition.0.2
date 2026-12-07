import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x91c4ed);
scene.fog = new THREE.Fog(0x91c4ed, 65, 180);

const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.1, 300);
camera.position.set(0, 1.7, 8);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xd9edff, 0x65744b, 2.0));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-25, 45, 20); sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -55; sun.shadow.camera.right = 55;
sun.shadow.camera.top = 55; sun.shadow.camera.bottom = -55;
scene.add(sun);

const mat = (color, roughness=1) => new THREE.MeshStandardMaterial({ color, roughness });
const grassMat = mat(0x638d45), concreteMat = mat(0x9b9b94), brickMat = mat(0x95624e);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), grassMat);
floor.rotation.x = -Math.PI/2; floor.receiveShadow = true; scene.add(floor);

// Simple Flatgrass-inspired blockout, not the original BSP map.
function box(x,y,z,sx,sy,sz,material) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(sx,sy,sz), material);
  m.position.set(x,y,z); m.castShadow = true; m.receiveShadow = true; scene.add(m); return m;
}
box(0, 0.5, -24, 14, 1, 10, concreteMat);
box(-17, 1.5, -12, 10, 3, 10, brickMat);
box(18, 1.5, -17, 12, 3, 8, concreteMat);
box(0, 0.3, 18, 24, 0.6, 3, concreteMat); // low ramp-like platform
const water = new THREE.Mesh(new THREE.PlaneGeometry(18, 12), new THREE.MeshStandardMaterial({color:0x347fa7, transparent:true, opacity:.78, roughness:.25}));
water.rotation.x=-Math.PI/2; water.position.set(28,.04,18); scene.add(water);

// Spawn pad
const spawn = new THREE.Mesh(new THREE.CylinderGeometry(2.5,2.5,.18,32), mat(0xb9b9b9));
spawn.position.set(0,.09,7); spawn.receiveShadow=true; scene.add(spawn);

// Props with deliberately simple gravity and floor collision.
const props = [];
for (let i=0;i<9;i++) {
  const size = .8 + (i%3)*.25;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size,size,size), mat([0xb66b45,0x7897b4,0xb7a45c][i%3]));
  mesh.position.set(-7+(i%3)*2.2, 2.5+Math.floor(i/3)*1.5, -2-Math.floor(i/3)*2.2);
  mesh.castShadow=true; mesh.receiveShadow=true; scene.add(mesh);
  props.push({mesh, vy:0, half:size/2});
}

// Character GLB is optional: copy your exported file to public/models/character.glb.
// This prototype uses a simple capsule-like placeholder if no model is present.
const player = new THREE.Group();
const body = new THREE.Mesh(new THREE.CapsuleGeometry(.38, .9, 4, 8), mat(0x405e8c));
body.position.y=.95; body.castShadow=true; player.add(body);
player.position.set(0,0,7); scene.add(player);
let characterLoaded = false;
}, undefined, () => console.info('No character.glb found; using placeholder character.'));
  player.remove(body);
  const model = gltf.scene;
  model.scale.setScalar(0.9);
  model.position.y = 0;
  model.traverse(o => { if (o.isMesh) { o.castShadow=true; o.receiveShadow=true; } });
  player.add(model); characterLoaded = true;
}, undefined, () => console.info('No character.glb found; using placeholder character.'));

// Controls: keyboard on desktop, virtual joystick + drag-look on touch.
const keys = new Set();
addEventListener('keydown', e => { keys.add(e.code); if (e.code==='Space') e.preventDefault(); });
addEventListener('keyup', e => keys.delete(e.code));
let yaw = 0, pitch = 0, verticalVelocity = 0, grounded = true;
let moveX=0, moveY=0, lookPointer=null, lastLookX=0, lastLookY=0;
renderer.domElement.addEventListener('click', () => { if (matchMedia('(pointer:fine)').matches) renderer.domElement.requestPointerLock?.(); });
addEventListener('mousemove', e => { if (document.pointerLockElement===renderer.domElement) { yaw -= e.movementX*.002; pitch -= e.movementY*.002; } });
const lookPad = document.getElementById('look-pad');
lookPad.addEventListener('pointerdown', e => { lookPointer=e.pointerId; lastLookX=e.clientX; lastLookY=e.clientY; lookPad.setPointerCapture(e.pointerId); });
lookPad.addEventListener('pointermove', e => { if (e.pointerId!==lookPointer) return; yaw -= (e.clientX-lastLookX)*.006; pitch -= (e.clientY-lastLookY)*.006; lastLookX=e.clientX; lastLookY=e.clientY; });
lookPad.addEventListener('pointerup', e => { if (e.pointerId===lookPointer) lookPointer=null; });
const movePad=document.getElementById('move-pad'), stick=document.getElementById('stick');
let movePointer=null;
movePad.addEventListener('pointerdown', e => { movePointer=e.pointerId; movePad.setPointerCapture(e.pointerId); updateStick(e); });
movePad.addEventListener('pointermove', e => { if(e.pointerId===movePointer) updateStick(e); });
function updateStick(e) {
  const r=movePad.getBoundingClientRect(), cx=r.left+r.width/2, cy=r.top+r.height/2;
  let dx=e.clientX-cx, dy=e.clientY-cy, len=Math.hypot(dx,dy), max=43;
  if(len>max){dx=dx/len*max;dy=dy/len*max;}
  stick.style.transform=`translate(${dx}px,${dy}px)`;
  moveX=dx/max; moveY=-dy/max;
}
function releaseMove(e){ if(e.pointerId===movePointer){movePointer=null;moveX=moveY=0;stick.style.transform='';} }
movePad.addEventListener('pointerup',releaseMove); movePad.addEventListener('pointercancel',releaseMove);
function jump(){ if(grounded){verticalVelocity=7.2;grounded=false;} }
document.getElementById('jump').addEventListener('pointerdown', jump);

const clock = new THREE.Clock();
function animate(){
  requestAnimationFrame(animate);
  const dt=Math.min(clock.getDelta(),.033);
  const forward = (keys.has('KeyW')||keys.has('ArrowUp') ? 1:0) - (keys.has('KeyS')||keys.has('ArrowDown') ? 1:0) + moveY;
  const strafe = (keys.has('KeyD')||keys.has('ArrowRight') ? 1:0) - (keys.has('KeyA')||keys.has('ArrowLeft') ? 1:0) + moveX;
  const speed=5.5, sin=Math.sin(yaw), cos=Math.cos(yaw);
  player.position.x += (strafe*cos-forward*sin)*speed*dt;
  player.position.z += (strafe*sin+forward*cos)*speed*dt;
  if(keys.has('Space')) jump();
  verticalVelocity -= 19*dt; player.position.y += verticalVelocity*dt;
  if(player.position.y<=0){player.position.y=0;verticalVelocity=0;grounded=true;}
  player.rotation.y=yaw;
  pitch=THREE.MathUtils.clamp(pitch,-1.25,1.25);
  const target=new THREE.Vector3(player.position.x,player.position.y+1.45,player.position.z);
  camera.position.copy(target);
  camera.rotation.order='YXZ'; camera.rotation.y=yaw; camera.rotation.x=pitch;

  for(const p of props){
    p.vy-=12*dt; p.mesh.position.y+=p.vy*dt;
    if(p.mesh.position.y-p.half<.02){p.mesh.position.y=p.half+.02;p.vy=0;}
  }
  renderer.render(scene,camera);
}
animate();
document.getElementById('loading').style.display='none';
addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});

// Everything an addon weapon shows or plays: view model, world model,
// entities it spawns, decals, effects and sounds.
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadAddonModel, loadAddonMaterial, addonFiles } from './source-model.js';

// 64 Source units are the player's 1.65 m eye height.
export const UNIT = 1.65 / 64;
// GMod draws view models with its own, narrower field of view.
const VIEW_FOV = 48.6;
// Source is Z up with +X forward; the game is Y up.
const SOURCE_TO_GAME = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const CAMERA_BASIS = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)));
const ACTIVITIES = {
  act_vm_primaryattack: ['shoot1', 'shoot', 'fire', 'fire01', 'primaryattack'],
  act_vm_secondaryattack: ['shoot2', 'altfire', 'secondaryattack'],
  act_vm_reload: ['reload'], act_vm_draw: ['draw', 'deploy'], act_vm_idle: ['idle', 'idle01', 'idle1']
};
const toGame = ([x, y, z]) => new THREE.Vector3(x, z, -y).multiplyScalar(UNIT);
const normalized = (path) => String(path || '').replace(/\\/g, '/').toLowerCase();

export class AddonWeaponView {
  constructor({ addon, scene, camera, onProblem }) {
    Object.assign(this, { addon, scene, camera, onProblem });
    this.view = new THREE.Group();
    camera.add(this.view);
    this.world = new THREE.Group();
    this.world.visible = false;
    scene.add(this.world);
    this.templates = new Map();
    this.entities = new Map();
    this.sounds = new Set();
    this.fading = [];
    this.mixer = null;
    this.clips = new Map();
    this.disposed = false;
  }

  /** Returns { sequence: seconds } so the Lua script can time itself. */
  async loadViewModel(path) {
    let model = null;
    try {
      model = await loadAddonModel(this.addon, path);
    } catch (error) {
      this.onProblem('View model failed to load: ' + (error?.message || error));
    }
    const durations = {};
    const holder = new THREE.Group();
    if (model) {
      holder.quaternion.copy(CAMERA_BASIS);
      holder.scale.setScalar(UNIT);
      holder.add(model.group);
      this.viewModel = model.group;
      this.clips = model.clips;
      this.mixer = new THREE.AnimationMixer(model.group);
      this.mixer.addEventListener('finished', () => this.play('act_vm_idle'));
      for (const [name, clip] of model.clips) durations[name] = clip.duration;
    } else if (await this.loadGltf(path, holder)) {
      // A GLB shipped beside the model path.
    } else {
      // Stock game models are not part of addons; a block stands in.
      if (path) this.onProblem('View model ' + path + ' is not inside this addon; showing a stand-in.');
      const block = new THREE.Mesh(new THREE.BoxGeometry(.05, .07, .26), new THREE.MeshStandardMaterial({ color: 0x444c55, roughness: .6 }));
      block.position.set(.3, -.27, -.62);
      holder.add(block);
    }
    this.view.add(holder);
    return durations;
  }

  async loadGltf(path, holder) {
    const stem = normalized(path).replace(/\.[a-z0-9]+$/, '');
    const file = stem && (addonFiles(this.addon).get(stem + '.glb') || addonFiles(this.addon).get(stem + '.gltf'));
    if (!file) return false;
    try {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const data = file.data instanceof Blob ? await file.data.arrayBuffer() : file.data;
      const model = (await new GLTFLoader().parseAsync(data, '')).scene;
      const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3());
      model.scale.multiplyScalar(0.55 / (Math.max(size.x, size.y, size.z) || 1));
      model.position.sub(new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3()));
      const placed = new THREE.Group();
      placed.position.set(.3, -.27, -.62);
      placed.add(model);
      holder.add(placed);
      return true;
    } catch (error) {
      this.onProblem('View model failed to load: ' + (error?.message || error));
      return false;
    }
  }

  async template(path) {
    const key = normalized(path);
    if (!this.templates.has(key)) {
      this.templates.set(key, loadAddonModel(this.addon, key).catch((error) => {
        this.onProblem('Model ' + key + ' failed to load: ' + (error?.message || error));
        return null;
      }));
    }
    return this.templates.get(key);
  }

  async instance(path) {
    const model = await this.template(path);
    if (!model) return null;
    const object = new THREE.Group();
    const mesh = cloneSkinned(model.group);
    object.add(mesh);
    object.scale.setScalar(UNIT);
    return object;
  }

  async loadWorldModel(path) {
    const object = await this.instance(path);
    if (object && !this.disposed) this.world.add(object);
  }

  play(name) {
    if (!this.mixer) return;
    const wanted = String(name).toLowerCase();
    const match = [wanted, ...(ACTIVITIES[wanted] || [])].map((key) => this.clips.get(key)).find(Boolean)
      // Sequences with other names still say which activity they are.
      || [...this.clips.values()].find((entry) => entry.activity?.toLowerCase() === wanted);
    if (!match) return;
    this.mixer.stopAllAction();
    const action = this.mixer.clipAction(match.clip);
    action.setLoop(match.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
    action.reset().play();
    this.mixer.update(0);
  }

  syncEntities(list) {
    const seen = new Set();
    for (const state of list) {
      seen.add(state.id);
      let entry = this.entities.get(state.id);
      if (!entry) {
        entry = { object: new THREE.Group(), velocity: new THREE.Vector3(), age: 0 };
        this.entities.set(state.id, entry);
        this.scene.add(entry.object);
        const holder = entry.object;
        (state.model ? this.instance(state.model) : Promise.resolve(null)).then((object) => {
          if (this.disposed) return;
          // Entities mostly use stock GMod models, which addons do not ship.
          if (object) holder.add(object);
          else if (state.sprite && this.addSprite(holder, state.sprite)) return;
          else if (this.standIn) holder.add(new THREE.Mesh(new THREE.BoxGeometry(.35, .35, .35), new THREE.MeshStandardMaterial({ color: 0x6fbf73 })));
        });
      }
      entry.object.position.copy(toGame(state.pos));
      const [pitch, yaw, roll] = state.ang.map(THREE.MathUtils.degToRad);
      entry.object.quaternion.copy(SOURCE_TO_GAME).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(roll, pitch, yaw, 'ZYX')));
      entry.velocity.copy(toGame(state.vel));
      entry.age = 0;
    }
    for (const [id, entry] of this.entities) {
      if (seen.has(id)) continue;
      this.scene.remove(entry.object);
      this.entities.delete(id);
    }
  }

  async decal(material, pos) {
    const source = await loadAddonMaterial(this.addon, material);
    if (!source?.map || this.disposed) return;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4),
      new THREE.MeshBasicMaterial({ map: source.map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
    mesh.rotation.set(-Math.PI / 2, 0, Math.random() * Math.PI * 2);
    mesh.position.copy(toGame(pos));
    mesh.position.y += 0.02;
    this.scene.add(mesh);
    this.fading.push({ object: mesh, age: 0, life: 20, opacity: 1 });
  }

  puff() {
    if (this.puffTexture) return this.puffTexture;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    const gradient = context.createRadialGradient(32, 32, 2, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,.8)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
    return (this.puffTexture = new THREE.CanvasTexture(canvas));
  }

  addSprite(holder, path) {
    const file = addonFiles(this.addon).get('materials/' + normalized(path));
    if (!file) return false;
    const url = URL.createObjectURL(new Blob([file.data], { type: 'image/png' }));
    const map = new THREE.TextureLoader().load(url, () => URL.revokeObjectURL(url));
    map.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true }));
    sprite.scale.setScalar(64 * UNIT);
    holder.add(sprite);
    return true;
  }

  /** Particles a lua/effects script asked for (Source units). */
  particles(list) {
    for (const p of list) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puff(), transparent: true, depthWrite: false,
        color: new THREE.Color(...p.c.map((value) => value / 255)) }));
      sprite.position.copy(toGame(p.p));
      this.scene.add(sprite);
      this.fading.push({ object: sprite, age: 0, life: Math.min(Math.max(p.life, 0.05), 8), opacity: Math.min(1, p.a / 255),
        velocity: toGame(p.v), gravity: toGame(p.g), size: [p.s0, p.s1].map((value) => value * 2 * UNIT) });
      // shortcut: particle .vmt textures are not used; load them per material if effects need their look.
    }
    while (this.fading.length > 140) this.remove(this.fading.shift().object);
  }

  /** Stand-in for a stock GMod effect such as Explosion or Sparks. */
  burst(name, pos) {
    const smoke = /smoke|dust/.test(name), big = /explosion|bang/.test(name);
    this.particles(Array.from({ length: big ? 24 : 8 }, () => {
      const spread = big ? 250 : 80;
      return { p: pos, v: [0, 1, 2].map(() => (Math.random() - 0.5) * spread), g: [0, 0, smoke ? 20 : -200],
        life: smoke ? 1.5 : 0.5, s0: big ? 16 : 3, s1: big ? 32 : 1, c: smoke ? [160, 160, 160] : [255, 180, 60], a: 220 };
    }));
  }

  /** Plain mist where the script sent a client effect: at the first point, drifting to the second. */
  effect(points) {
    if (!points?.length) return;
    const from = toGame(points[0]);
    const far = points[1] && Math.hypot(...points[1]) > 2;
    const to = far ? toGame(points[1]) : from.clone();
    for (let i = 0; i < 6; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puff(), transparent: true, depthWrite: false, opacity: 0 }));
      sprite.position.copy(from);
      const target = to.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(0.45));
      this.scene.add(sprite);
      this.fading.push({ object: sprite, age: 0, life: 1.6 + Math.random(), opacity: 0.35, from: from.clone(), to: target });
    }
    while (this.fading.length > 140) this.remove(this.fading.shift().object);
  }

  sound(name, id) {
    const wanted = 'sound/' + normalized(name).replace(/^[*#@<>^)!?]+/, '');
    const file = addonFiles(this.addon).get(wanted);
    if (!file) return; // stock game sounds are not included in addons
    const url = URL.createObjectURL(file.data instanceof Blob ? file.data : new Blob([file.data]));
    const audio = new Audio(url);
    // A 'smpl' chunk marks a looping WAV; only sounds the script can stop may loop.
    if (id !== undefined) {
      new Response(file.data).arrayBuffer().then((data) => { audio.loop = new TextDecoder('latin1').decode(data).includes('smpl'); });
      this.stopSound(id);
    }
    const entry = { audio, id };
    const done = () => { URL.revokeObjectURL(url); this.sounds.delete(entry); };
    this.sounds.add(entry);
    audio.addEventListener('ended', done);
    audio.play().catch(done);
  }

  soundVolume(id, volume) {
    for (const entry of this.sounds) if (entry.id === id) entry.audio.volume = Math.min(1, Math.max(0, volume));
  }

  stopSound(id) {
    for (const entry of this.sounds) {
      if (entry.id !== id) continue;
      entry.audio.pause();
      this.sounds.delete(entry);
    }
  }

  remove(object) {
    this.scene.remove(object);
    object.material?.dispose();
    if (!object.isSprite) object.geometry?.dispose();
  }

  update(dt, { equipped, firstPerson, hand, yaw }) {
    // Taking the weapon out plays its draw animation, then the listener above goes to idle.
    if (equipped && !this.wasEquipped) this.play(this.clips.size ? 'act_vm_draw' : '');
    this.wasEquipped = equipped;
    this.view.visible = equipped && firstPerson;
    const k = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(VIEW_FOV) / 2);
    this.view.scale.set(k, k, 1);
    this.mixer?.update(dt);
    this.world.visible = equipped && !firstPerson && Boolean(hand);
    if (this.world.visible) {
      hand.getWorldPosition(this.world.position);
      // Model +X forward, turned to where the player looks.
      this.world.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).multiply(CAMERA_BASIS);
    }
    for (const entry of this.entities.values()) {
      entry.age += dt;
      if (entry.age < 0.1) entry.object.position.addScaledVector(entry.velocity, dt);
    }
    this.fading = this.fading.filter((item) => {
      item.age += dt;
      if (item.age >= item.life) { this.remove(item.object); return false; }
      const left = 1 - item.age / item.life;
      if (item.velocity) {
        item.velocity.addScaledVector(item.gravity, dt);
        item.object.position.addScaledVector(item.velocity, dt);
        item.object.scale.setScalar(THREE.MathUtils.lerp(item.size[1], item.size[0], left));
        item.object.material.opacity = item.opacity * left;
      } else if (item.from) {
        item.object.position.lerpVectors(item.from, item.to, 1 - Math.exp(-item.age * 4));
        item.object.scale.setScalar(0.12 + item.age * 0.55);
        item.object.material.opacity = item.opacity * left * Math.min(1, item.age * 8);
      } else item.object.material.opacity = Math.min(1, left * 4);
      return true;
    });
  }

  dispose() {
    this.disposed = true;
    this.camera.remove(this.view);
    this.scene.remove(this.world);
    for (const entry of this.entities.values()) this.scene.remove(entry.object);
    this.fading.forEach((item) => this.remove(item.object));
    this.sounds.forEach((entry) => { entry.audio.loop = false; entry.audio.pause(); });
    this.entities.clear();
    this.sounds.clear();
    this.fading = [];
  }
}

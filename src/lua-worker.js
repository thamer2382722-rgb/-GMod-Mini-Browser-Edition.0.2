// Restricted Lua worker for SWEPs. Addon Lua gets no DOM, network, storage or
// JavaScript access: it only sees the adapter below, and talks back through JSON.
let runtime = null;

async function getFengari() {
  if (!self.fengari) {
    self.window = self;
    const response = await fetch('https://cdn.jsdelivr.net/npm/fengari-web@0.1.4/dist/fengari-web.js', { mode: 'cors', cache: 'force-cache' });
    if (!response.ok) throw new Error('Could not download Fengari browser runtime (' + response.status + ').');
    const blobUrl = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
    try { importScripts(blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
  }
  if (!self.fengari) throw new Error('Fengari browser runtime did not initialize.');
  return self.fengari;
}

// GMod's Lua accepts C-style operators and comments; standard Lua does not.
function fromGLua(source) {
  const token = /(--\[(=*)\[[\s\S]*?\]\2\]|--[^\n]*)|(\[(=*)\[[\s\S]*?\]\4\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(\/\*[\s\S]*?\*\/)|(\/\/[^\n]*)|(!=|&&|\|\||!)/g;
  return String(source).replace(/^\uFEFF/, '').replace(token, (m, comment, _a, string, _b, block, line, op) => {
    if (comment || string) return m;
    if (block) return ' ' + block.replace(/[^\n]/g, ' ');
    if (line) return '';
    return { '!=': '~=', '&&': ' and ', '||': ' or ', '!': ' not ' }[op];
  });
}

const PRELUDE = String.raw`
local load, rawget, rawset, setmetatable, type, tostring, tonumber, ipairs, pairs, select =
  load, rawget, rawset, setmetatable, type, tostring, tonumber, ipairs, pairs, select
local events, reported, timers, now = {}, {}, {}, 0
__sources, __folder = {}, ''
SERVER, CLIENT = true, false

local function emit(kind, data) data = data or {}; data.type = kind; events[#events + 1] = data end
local function unsupported(name)
  if not reported[name] then reported[name] = true; emit('unsupported', { name = name }) end
end

local stubs = {}
local function missing(name)
  if stubs[name] then return stubs[name] end
  local stub = setmetatable({ __missing = true }, {
    __index = function(_, k) return missing(name .. '.' .. tostring(k)) end,
    __newindex = function() end,
    __call = function() unsupported(name); return stubs[name] end })
  stubs[name] = stub
  return stub
end
function IsValid(v)
  if type(v) ~= 'table' then return v ~= nil and v ~= false end
  if rawget(v, '__missing') or rawget(v, '__null') then return false end
  return true
end

-- Vectors, angles and small value types -------------------------------------
local V = {}
V.__index = V
function Vector(x, y, z) return setmetatable({ x = x or 0, y = y or 0, z = z or 0 }, V) end
local function parts(v) if type(v) == 'number' then return v, v, v end return v.x, v.y, v.z end
local function op(f) return function(a, b)
  local ax, ay, az = parts(a); local bx, by, bz = parts(b)
  return Vector(f(ax, bx), f(ay, by), f(az, bz)) end end
V.__add = op(function(a, b) return a + b end)
V.__sub = op(function(a, b) return a - b end)
V.__mul = op(function(a, b) return a * b end)
V.__div = op(function(a, b) return a / b end)
V.__unm = function(a) return Vector(-a.x, -a.y, -a.z) end
function V:Length() return math.sqrt(self.x^2 + self.y^2 + self.z^2) end
function V:GetNormalized() local l = self:Length(); return l > 0 and self / l or Vector() end
function V:Normalize() local n = self:GetNormalized(); self.x, self.y, self.z = n.x, n.y, n.z end
function V:Distance(o) return (self - o):Length() end
function V:Dot(o) return self.x * o.x + self.y * o.y + self.z * o.z end
function V:Angle() return Angle(-math.deg(math.atan(self.z, math.sqrt(self.x^2 + self.y^2))), math.deg(math.atan(self.y, self.x)), 0) end
function Angle(p, y, r)
  local a = { p = p or 0, y = y or 0, r = r or 0 }
  function a:Forward() local p, y = math.rad(self.p), math.rad(self.y); return Vector(math.cos(p) * math.cos(y), math.cos(p) * math.sin(y), -math.sin(p)) end
  function a:Right() local y = math.rad(self.y); return Vector(math.sin(y), -math.cos(y), 0) end
  function a:Up() return Vector(0, 0, 1) end
  return a
end
function Color(r, g, b, a) return { r = r, g = g, b = b, a = a or 255 } end
vector_origin, angle_zero, color_white = Vector(), Angle(), Color(255, 255, 255)

-- Library helpers ------------------------------------------------------------
local random = math.random
math.random = function(a, b)
  if a == nil then return random() end
  if b == nil then a, b = 1, a end
  return random(math.floor(a), math.floor(b))
end
math.Rand = function(a, b) return a + random() * (b - a) end
math.Clamp = function(v, lo, hi) return math.max(lo, math.min(hi, v)) end
math.Round = function(v, d) local m = 10 ^ (d or 0); return math.floor(v * m + 0.5) / m end
math.pow = math.pow or function(a, b) return a ^ b end
table.getn = function(t) return #t end
table.Random = function(t) return t[random(#t)] end
table.HasValue = function(t, v) for _, x in pairs(t) do if x == v then return true end end return false end
unpack = table.unpack

function CurTime() return now end
function RealTime() return now end
function FrameTime() return 0.05 end
function IsFirstTimePredicted() return true end
function AddCSLuaFile() end
function SuppressHostEvents() end
function include(path)
  path = string.lower((string.gsub(path, '\\', '/')))
  local source = __sources[__folder .. path] or __sources['lua/' .. path] or __sources[path]
  if not source then unsupported('include("' .. path .. '"): file not in this addon'); return end
  local chunk, err = load(source, '@' .. path, 't')
  if not chunk then error(err, 0) end
  return chunk()
end
function Sound(name) return name end
function Model(name) return name end
function Material(name) return name end
function print(...) end
function Msg() end
MsgN, MsgC = Msg, Msg
function ErrorNoHalt(t) emit('message', { name = tostring(t) }) end
NULL = setmetatable({ __null = true }, { __index = function(_, k) return function() return false end end })

util = { PrecacheModel = function() end, PrecacheSound = function() end, AddNetworkString = function() end }
function util.TraceLine(t)
  unsupported('util.TraceLine/TraceHull hit detection (traces always miss)')
  return { Hit = false, HitWorld = false, Entity = NULL, HitPos = t and t.endpos or Vector(), HitNormal = Vector(0, 0, 1) }
end
util.TraceHull = util.TraceLine
timer = {
  Simple = function(d, f) timers[#timers + 1] = { at = now + d, f = f } end,
  Create = function(name, d, reps, f) timer.Remove(name); timers[#timers + 1] = { at = now + d, f = f, name = name, d = d, left = reps == 0 and math.huge or reps } end,
  Remove = function(name) for i = #timers, 1, -1 do if timers[i].name == name then table.remove(timers, i) end end end,
  Exists = function(name) for _, t in ipairs(timers) do if t.name == name then return true end end return false end }
hook = { Add = function() unsupported('hook.Add') end, Remove = function() end, Run = function() end }
game = { AddParticles = function() end, AddDecal = function() end, SinglePlayer = function() return true end }
sound = { Add = function() end, Play = function(n) emit('sound', { name = tostring(n) }) end }
language = { Add = function() end }
killicon = { Add = function() end, AddFont = function() end }
scripted_ents = { Register = function() end }
function GetConVar() return { GetFloat = function() return 1 end, GetInt = function() return 1 end, GetBool = function() return false end } end
CreateConVar, CreateClientConVar = GetConVar, GetConVar
ents = { Create = function(class)
  emit('entity', { class = tostring(class) })
  return setmetatable({}, { __index = function(_, k) return function() end end })
end }

-- The player -----------------------------------------------------------------
local P = { hp = 100, pos = Vector(0, 0, 64), aim = Vector(1, 0, 0) }
function P:GetShootPos() return self.pos end
P.EyePos = P.GetShootPos
function P:GetPos() return self.pos - Vector(0, 0, 64) end
function P:GetAimVector() return self.aim end
function P:EyeAngles() return self.aim:Angle() end
function P:GetVelocity() return Vector() end
function P:Health() return self.hp end
function P:GetMaxHealth() return 100 end
function P:SetHealth(v) self.hp = math.max(0, math.min(100, math.floor(v))) end
function P:IsPlayer() return true end
function P:IsValid() return true end
function P:IsNPC() return false end
function P:Alive() return self.hp > 0 end
function P:OnGround() return true end
function P:GetActiveWeapon() return SWEP end
function P:GetInternalVariable() return nil end
function P:LagCompensation() end
function P:SetAnimation() end
function P:ViewPunch() end
function P:MuzzleFlash() end
function P:KeyDown() return false end
P.KeyPressed = P.KeyDown
function P:FireBullets(b) emit('bullet', { damage = tonumber(b.Damage) or 0, count = tonumber(b.Num) or 1, spread = b.Spread and b.Spread.x or 0 }) end
function P:GetViewModel()
  return setmetatable({
    LookupSequence = function(_, n) return n end,
    SendViewModelMatchingSequence = function(_, n) emit('animation', { name = tostring(n) }) end,
    SequenceDuration = function() return 0.5 end, GetPlaybackRate = function() return 1 end,
    GetSequence = function() return 0 end, SetPlaybackRate = function() end },
    { __index = function(_, k) return missing('ViewModel:' .. k) end })
end
function P:GetAmmoCount() return SWEP.__reserve or 0 end
function P:RemoveAmmo(n) SWEP.__reserve = math.max(0, (SWEP.__reserve or 0) - n) end
function P:GiveAmmo(n) SWEP.__reserve = (SWEP.__reserve or 0) + n end
function P:SetAmmo(n) SWEP.__reserve = n end
setmetatable(P, { __index = function(_, k)
  if type(k) == 'string' and k:match('^%u') then return missing('Player:' .. k) end end })
function LocalPlayer() return P end

-- weapon_base ----------------------------------------------------------------
local W = {}
function W:GetOwner() return P end
function W:SetHoldType(t) self.__holdtype = t end
function W:GetHoldType() return self.__holdtype or '' end
W.SetWeaponHoldType = W.SetHoldType
function W:EmitSound(n) emit('sound', { name = tostring(n) }) end
function W:SendWeaponAnim(n) emit('animation', { name = tostring(n) }) end
function W:ShootEffects() end
function W:MuzzleFlash() end
function W:SequenceDuration() return 0.5 end
function W:GetSequenceName(n) return tostring(n) end
function W:Clip1() return self.__clip1 end
function W:Clip2() return self.__clip2 end
function W:SetClip1(n) self.__clip1 = math.floor(n) end
function W:SetClip2(n) self.__clip2 = math.floor(n) end
function W:Ammo1() return self.__reserve end
function W:Ammo2() return 0 end
function W:TakePrimaryAmmo(n) if self.__clip1 >= 0 then self.__clip1 = math.max(0, self.__clip1 - n) else self.__reserve = math.max(0, self.__reserve - n) end end
function W:TakeSecondaryAmmo(n) if self.__clip2 >= 0 then self.__clip2 = math.max(0, self.__clip2 - n) end end
function W:SetNextPrimaryFire(t) self.__next1 = t end
function W:SetNextSecondaryFire(t) self.__next2 = t end
function W:GetNextPrimaryFire() return self.__next1 end
function W:GetNextSecondaryFire() return self.__next2 end
function W:CanPrimaryAttack()
  if self.__clip1 == 0 then self:EmitSound('Weapon_Pistol.Empty'); self:SetNextPrimaryFire(now + 0.2); self:Reload(); return false end
  return true
end
function W:CanSecondaryAttack() return self.__clip2 ~= 0 end
function W:ShootBullet(damage, num, cone) P:FireBullets({ Damage = damage, Num = num, Spread = Vector(cone, cone, 0) }) end
function W:DefaultReload()
  local size = self.Primary.ClipSize or -1
  if size <= 0 or self.__clip1 >= size or self.__reserve <= 0 then return false end
  local take = math.min(size - self.__clip1, self.__reserve)
  self.__clip1, self.__reserve = self.__clip1 + take, self.__reserve - take
  self.__next1, self.__next2 = now + 1.5, now + 1.5
  emit('reload')
  return true
end
function W:Reload() self:DefaultReload() end
function W:Initialize() end
function W:Deploy() return true end
function W:Holster() return true end
function W:Think() end
function W:PrimaryAttack() if self:CanPrimaryAttack() then self:ShootBullet(10, 1, 0.02); self:TakePrimaryAmmo(1) end end
function W:SecondaryAttack() end
function W:NetworkVar(_, _, name)
  local value = 0
  self['Set' .. name] = function(_, v) value = v end
  self['Get' .. name] = function() return value end
end
function W:IsValid() return true end

SWEP = { Primary = {}, Secondary = {} }
weapons = { Register = function(def, name) SWEP = def; SWEP.ClassName = name end, GetStored = function() return SWEP end }

for _, name in ipairs({ 'render', 'surface', 'draw', 'net', 'vgui', 'cam', 'concommand', 'constraint', 'physenv', 'file', 'http', 'sql', 'input', 'gui', 'player', 'team', 'engine', 'ParticleEffect', 'ParticleEmitter', 'EffectData', 'DamageInfo' }) do
  _G[name] = missing(name)
end
util = setmetatable(util, { __index = function(_, k) return missing('util.' .. k) end })
setmetatable(_G, { __index = function(_, k)
  if type(k) == 'string' and k:match('^[%u%d_]+$') and #k > 2 and k ~= 'SWEP' then return k end end })

-- Host entry points -----------------------------------------------------------
local function quote(s) return '"' .. s:gsub('[%c\\"]', function(c) return string.format('\\u%04x', c:byte()) end) .. '"' end
local function json(v)
  local t = type(v)
  if t == 'string' then return quote(v:sub(1, 300)) end
  if t == 'number' then return (v ~= v or v == math.huge or v == -math.huge) and '0' or tostring(v) end
  if t == 'boolean' then return tostring(v) end
  if t ~= 'table' then return 'null' end
  local out = {}
  if #v > 0 then for i = 1, #v do out[i] = json(v[i]) end return '[' .. table.concat(out, ',') .. ']' end
  for k, x in pairs(v) do out[#out + 1] = quote(tostring(k)) .. ':' .. json(x) end
  return '{' .. table.concat(out, ',') .. '}'
end
local function guard(label, f, ...)
  local ok, err = pcall(f, ...)
  if not ok then
    local text = label .. ': ' .. tostring(err)
    if not reported[text] then reported[text] = true; emit('error', { name = text }) end
  end
  return ok
end
local function state()
  local out = { events = events, clip = SWEP.__clip1, reserve = SWEP.__reserve, health = P.hp,
    automatic = SWEP.Primary.Automatic == true, next = SWEP.__next1 }
  events = {}
  local text = json(out)
  return (text:gsub('"events":{}', '"events":[]'))
end

function __setup()
  setmetatable(SWEP, { __index = W })
  SWEP.Primary, SWEP.Secondary = SWEP.Primary or {}, SWEP.Secondary or {}
  local function start(t)
    local size, given = t.ClipSize or -1, t.DefaultClip or -1
    if size <= 0 then return -1, math.max(given, 0) end
    local extra = math.max(given - size, 0)
    -- Weapons that use an ammo type start with three spare clips, like picking up ammo.
    local typed = t.Ammo and t.Ammo ~= '' and t.Ammo:lower() ~= 'none'
    return math.min(given < 0 and size or given, size), extra > 0 and extra or (typed and size * 3 or 0)
  end
  SWEP.__clip1, SWEP.__reserve = start(SWEP.Primary)
  SWEP.__clip2 = start(SWEP.Secondary)
  SWEP.__next1, SWEP.__next2 = 0, 0
  SWEP.Owner, SWEP.Weapon = P, SWEP
  if SWEP.SetupDataTables then guard('SetupDataTables', SWEP.SetupDataTables, SWEP) end
  guard('Initialize', SWEP.Initialize, SWEP)
  guard('Deploy', SWEP.Deploy, SWEP)
end

function __step(t, hp, down1, press1, press2, pressR)
  now, P.hp = t, hp
  for i = #timers, 1, -1 do
    local job = timers[i]
    if job and now >= job.at then
      if job.left and job.left > 1 then job.left, job.at = job.left - 1, now + job.d else table.remove(timers, i) end
      guard('timer', job.f)
    end
  end
  guard('Think', SWEP.Think, SWEP)
  if pressR then guard('Reload', SWEP.Reload, SWEP) end
  if (press1 or (down1 and SWEP.Primary.Automatic)) and now >= SWEP.__next1 then
    SWEP.__next1 = now + 0.1
    guard('PrimaryAttack', SWEP.PrimaryAttack, SWEP)
  end
  if press2 and now >= SWEP.__next2 then
    SWEP.__next2 = now + 0.1
    guard('SecondaryAttack', SWEP.SecondaryAttack, SWEP)
  end
  return state()
end

function __invoke(method)
  guard(method, SWEP[method], SWEP)
  return state()
end

dofile, loadfile, require, package, io, os, debug, js, string.dump = nil, nil, nil, nil, nil, nil, nil, nil, nil
_G.load, _G.loadstring = nil, nil
`;

const METHODS = ['Initialize', 'Deploy', 'Holster', 'Think', 'PrimaryAttack', 'SecondaryAttack', 'Reload', 'DrawHUD'];

async function buildRuntime(files, folder) {
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = await getFengari();
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const fail = () => { const text = to_jsstring(lua.lua_tostring(L, -1)); lua.lua_settop(L, 0); return text; };
  const run = (source, name) => {
    const bytes = to_luastring(source);
    if (lauxlib.luaL_loadbuffer(L, bytes, bytes.length, to_luastring('@' + name)) !== lua.LUA_OK) return fail();
    if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) return fail();
    return '';
  };
  // Returns the string result of a global Lua function.
  const call = (name, args = []) => {
    lua.lua_getglobal(L, to_luastring(name));
    for (const arg of args) {
      if (typeof arg === 'number') lua.lua_pushnumber(L, arg);
      else if (typeof arg === 'boolean') lua.lua_pushboolean(L, arg);
      else lua.lua_pushstring(L, to_luastring(String(arg)));
    }
    if (lua.lua_pcall(L, args.length, 1, 0) !== lua.LUA_OK) throw new Error(fail());
    const out = lua.lua_type(L, -1) === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(L, -1)) : '';
    lua.lua_settop(L, 0);
    return out;
  };

  const setupError = run(PRELUDE, 'gmod-adapter');
  if (setupError) throw new Error('Lua sandbox setup failed: ' + setupError);

  const sources = new Map(files.map((file) => [String(file.path).replace(/\\/g, '/').toLowerCase(), fromGLua(file.source)]));
  lua.lua_getglobal(L, to_luastring('__sources'));
  for (const [path, source] of sources) {
    lua.lua_pushstring(L, to_luastring(path));
    lua.lua_pushstring(L, to_luastring(source));
    lua.lua_settable(L, -3);
  }
  lua.lua_settop(L, 0);

  // A SWEP is either a single file or a folder with shared.lua / init.lua.
  const target = folder.toLowerCase().replace(/\\/g, '/').replace(/\/$/, '');
  const single = target.endsWith('.lua');
  const base = single ? target.slice(0, target.lastIndexOf('/') + 1) : target + '/';
  lua.lua_pushstring(L, to_luastring(base));
  lua.lua_setglobal(L, to_luastring('__folder'));
  const entry = single ? [target]
    : [sources.has(base + 'init.lua') ? base + 'init.lua' : base + 'shared.lua'].filter((path) => sources.has(path));
  if (!entry.length) throw new Error('No init.lua or shared.lua in ' + target);
  // Server init normally include()s shared.lua itself; load it first if it does not.
  if (!single && entry[0].endsWith('init.lua') && sources.has(base + 'shared.lua')
      && !/include\s*\(\s*["']shared\.lua/i.test(sources.get(entry[0]))) entry.unshift(base + 'shared.lua');

  const errors = [];
  for (const path of entry) {
    const error = run(sources.get(path), path);
    if (error) errors.push(error.slice(0, 240));
  }
  if (errors.length) throw new Error('SWEP script failed to load: ' + errors.join(' | '));

  const has = {};
  for (const method of METHODS) {
    lua.lua_getglobal(L, to_luastring('SWEP'));
    lua.lua_getfield(L, -1, to_luastring(method));
    has[method] = lua.lua_type(L, -1) === lua.LUA_TFUNCTION;
    lua.lua_settop(L, 0);
  }
  const field = (...path) => {
    lua.lua_getglobal(L, to_luastring('SWEP'));
    for (const key of path) {
      if (!lua.lua_istable(L, -1)) break;
      lua.lua_getfield(L, -1, to_luastring(key));
    }
    const type = lua.lua_type(L, -1);
    const value = type === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(L, -1))
      : type === lua.LUA_TNUMBER ? lua.lua_tonumber(L, -1) : '';
    lua.lua_settop(L, 0);
    return value;
  };
  call('__setup');
  const metadata = {
    // "#weapon_x" is a translation token the browser cannot look up.
    printName: String(field('PrintName')).startsWith('#') || !field('PrintName')
      ? target.split('/').pop().replace(/\.lua$/, '').replace(/^weapon_/, '').replace(/[_-]/g, ' ')
      : String(field('PrintName')),
    category: String(field('Category')),
    base: String(field('Base')),
    holdType: String(field('HoldType') || field('__holdtype')),
    viewModel: String(field('ViewModel')),
    worldModel: String(field('WorldModel')),
    primaryAmmo: String(field('Primary', 'Ammo')),
    clipSize: Number(field('Primary', 'ClipSize')) || 0,
    methods: has,
    errors
  };
  if (metadata.base && metadata.base !== 'weapon_base') {
    metadata.errors.push('Weapon base "' + metadata.base + '" is not provided; its behaviour is missing.');
  }
  return { metadata, call };
}

self.onmessage = async (event) => {
  const message = event.data || {};
  try {
    if (message.type === 'init') {
      runtime = await buildRuntime(message.files || [], message.folder || '');
      self.postMessage({ id: message.id, ok: true, metadata: runtime.metadata });
    } else if (runtime && (message.type === 'step' || message.type === 'invoke')) {
      const text = message.type === 'step'
        ? runtime.call('__step', [message.now, message.health, !!message.down1, !!message.press1, !!message.press2, !!message.pressR])
        : runtime.call('__invoke', [message.method]);
      self.postMessage({ id: message.id, ok: true, ...JSON.parse(text) });
    }
  } catch (error) {
    self.postMessage({ id: message.id, ok: false, error: String(error?.message || error).slice(0, 500) });
  }
};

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

// GMod's `continue`: wrap the loop body in do...end and jump to a label after it.
function addContinue(source) {
  if (!/\bcontinue\b/.test(source)) return source;
  const lexer = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|[.:]?[A-Za-z_]\w*/g;
  const blocks = [], edits = [];
  let loop = null, labels = 0;
  for (const match of source.matchAll(lexer)) {
    const word = match[0], at = match.index, end = at + word.length;
    if (word === 'for' || word === 'while') loop = { loop: true };
    else if (word === 'do') { blocks.push(loop ? { ...loop, body: end } : {}); loop = null; }
    else if (word === 'repeat') blocks.push({ loop: true, body: end });
    else if (word === 'function') blocks.push({ fn: true });
    else if (word === 'if') blocks.push({});
    else if (word === 'continue') {
      for (let i = blocks.length - 1; i >= 0 && !blocks[i].fn; i--) {
        if (!blocks[i].loop) continue;
        blocks[i].label ||= '__continue' + (++labels);
        edits.push([at, end, 'goto ' + blocks[i].label]);
        break;
      }
    } else if (word === 'end' || word === 'until') {
      const block = blocks.pop();
      if (block?.label) edits.push([block.body, block.body, ' do '], [at, at, ' end ::' + block.label + ':: ']);
    }
  }
  return edits.sort((a, b) => b[0] - a[0]).reduce((out, [from, to, text]) => out.slice(0, from) + text + out.slice(to), source);
}

// GMod's Lua accepts C-style operators and comments; standard Lua does not.
function fromGLua(source) {
  const token = /(--\[(=*)\[[\s\S]*?\]\2\]|--[^\n]*)|(\[(=*)\[[\s\S]*?\]\4\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(\/\*[\s\S]*?\*\/)|(\/\/[^\n]*)|(!=|&&|\|\||!)/g;
  return addContinue(String(source).replace(/^\uFEFF/, '').replace(token, (m, comment, _a, string, _b, block, line, op) => {
    if (comment || string) return m;
    if (block) return ' ' + block.replace(/[^\n]/g, ' ');
    if (line) return '';
    return { '!=': '~=', '&&': ' and ', '||': ' or ', '!': ' not ' }[op];
  }));
}

const PRELUDE = String.raw`
local load, rawget, rawset, setmetatable, type, tostring, tonumber, ipairs, pairs, select =
  load, rawget, rawset, setmetatable, type, tostring, tonumber, ipairs, pairs, select
local events, reported, timers, now = {}, {}, {}, 0
__sources, __folder, __durations = {}, '', {}
SERVER, CLIENT = true, false

local soundScripts, entityMode = {}, false
local function emit(kind, data)
  data = data or {}; data.type = kind
  local script = kind == 'sound' and soundScripts[string.lower(data.name)]
  if script then
    if type(script) == 'table' then script = script[math.random(#script)] end
    data.name = tostring(script)
  end
  events[#events + 1] = data
end
local function unsupported(name)
  if not reported[name] then reported[name] = true; emit('unsupported', { name = name }) end
end

local stubs = {}
local function missing(name)
  if stubs[name] then return stubs[name] end
  local stub = setmetatable({ __missing = true }, {
    __index = function(_, k) if type(k) == 'number' then return nil end return missing(name .. '.' .. tostring(k)) end,
    __pairs = function() return function() return nil end end,
    __len = function() return 0 end,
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
V.__eq = function(a, b) return a.x == b.x and a.y == b.y and a.z == b.z end
function V:Length2D() return math.sqrt(self.x^2 + self.y^2) end
function V:LengthSqr() return self.x^2 + self.y^2 + self.z^2 end
function V:DistToSqr(o) return (self - o):LengthSqr() end
function LerpVector(f, a, b) return a + (b - a) * f end
function Lerp(f, a, b) return a + (b - a) * f end
function VectorRand() return Vector(math.random() * 2 - 1, math.random() * 2 - 1, math.random() * 2 - 1) end
function Angle(p, y, r)
  local a = { p = p or 0, y = y or 0, r = r or 0 }
  function a:Forward() local p, y = math.rad(self.p), math.rad(self.y); return Vector(math.cos(p) * math.cos(y), math.cos(p) * math.sin(y), -math.sin(p)) end
  function a:Right() local y = math.rad(self.y); return Vector(math.sin(y), -math.cos(y), 0) end
  function a:Up() local p, y = math.rad(self.p), math.rad(self.y); return Vector(math.sin(p) * math.cos(y), math.sin(p) * math.sin(y), math.cos(p)) end
  return a
end
function Color(r, g, b, a) return { r = r, g = g, b = b, a = a or 255 } end
vector_origin, angle_zero, color_white = Vector(), Angle(), Color(255, 255, 255)
vector_up = Vector(0, 0, 1)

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

local floorZ, decals = 0, {}
local function xyz(v) return { v.x, v.y, v.z } end
util = { PrecacheModel = function() end, PrecacheSound = function() end, AddNetworkString = function() end }
function util.TraceLine(t)
  unsupported('traces only hit the ground, not walls, props or NPCs')
  local from, to = t.start or Vector(), t.endpos or Vector()
  if from.z > floorZ and to.z <= floorZ then
    local hit = from + (to - from) * ((from.z - floorZ) / (from.z - to.z))
    return { Hit = true, HitWorld = true, Entity = NULL, HitPos = hit, HitNormal = Vector(0, 0, 1) }
  end
  return { Hit = false, HitWorld = false, Entity = NULL, HitPos = to, HitNormal = Vector(0, 0, 1) }
end
util.TraceHull = util.TraceLine
function util.BlastDamage(_, _, pos, radius, damage)
  local far = LocalPlayer():WorldSpaceCenter():Distance(pos)
  if far < radius then LocalPlayer():TakeDamage(math.floor(damage * (1 - far / radius))) end
end
function util.Decal(name, from, to)
  local tr = util.TraceLine({ start = from, endpos = to })
  if tr.Hit then emit('decal', { material = decals[name] or tostring(name), pos = xyz(tr.HitPos) }) end
end
resource = { AddWorkshop = function() end, AddFile = function() end, AddSingleFile = function() end }
GAMEMODE = { Name = 'Sandbox' }
timer = {
  Simple = function(d, f) timers[#timers + 1] = { at = now + d, f = f } end,
  Create = function(name, d, reps, f) timer.Remove(name); timers[#timers + 1] = { at = now + d, f = f, name = name, d = d, left = reps == 0 and math.huge or reps } end,
  Remove = function(name) for i = #timers, 1, -1 do if timers[i].name == name then table.remove(timers, i) end end end,
  Destroy = function(name) timer.Remove(name) end,
  Exists = function(name) for _, t in ipairs(timers) do if t.name == name then return true end end return false end }
hook = { Add = function() unsupported('hook.Add (game events are not fired)') end, Remove = function() end, Run = function() end }
game = { AddAmmoType = function() end, AddParticles = function() end, AddDecal = function(name, material) decals[name] = material end, SinglePlayer = function() return true end }
sound = { Add = function(t) if type(t) == 'table' and t.name and t.sound then soundScripts[string.lower(t.name)] = t.sound end end, Play = function(n) emit('sound', { name = tostring(n) }) end }
language = { Add = function() end }
killicon = { Add = function() end, AddFont = function() end }
scripted_ents = { Register = function() end }
cleanup = { Add = function() end, Register = function() end }
undo = { Create = function() end, AddEntity = function() end, SetPlayer = function() end, Finish = function() end }
function GetConVar() return { GetFloat = function() return 1 end, GetInt = function() return 1 end, GetBool = function() return false end } end
CreateConVar, CreateClientConVar = GetConVar, GetConVar

function RecipientFilter()
  local f = {}
  return setmetatable(f, { __index = function() return function() return f end end })
end
local soundIds = 0
function CreateSound(_, name)
  soundIds = soundIds + 1
  local id = soundIds
  local patchObject, volume = {}, 1
  function patchObject:Play() volume = 1; emit('sound', { name = tostring(name), id = id }) end
  function patchObject:ChangeVolume(v) if v ~= volume then volume = v; emit('soundvolume', { id = id, volume = v }) end end
  patchObject.PlayEx = patchObject.Play
  function patchObject:Stop() emit('soundstop', { id = id }) end
  patchObject.FadeOut = patchObject.Stop
  return setmetatable(patchObject, { __index = function() return function() end end })
end

-- Messages to the client: client code is not run, so the host shows a plain effect.
local message
local netLibrary = {
  Start = function(name) message = { name = tostring(name), points = {} } end,
  WriteVector = function(v) if message and v then message.points[#message.points + 1] = xyz(v) end end }
local function send()
  if message then emit('effect', message); unsupported('client-side effects for net message "' .. message.name .. '"'); message = nil end
end
netLibrary.Send, netLibrary.Broadcast, netLibrary.SendPVS, netLibrary.SendPAS = send, send, send, send
net = setmetatable(netLibrary, { __index = function() return function() end end })

-- Entities -------------------------------------------------------------------
local E, entities, classes, entityIds = {}, {}, {}, 0
function E:IsValid() return not rawget(self, '__null') end
function E:IsPlayer() return false end
function E:IsNPC() return false end
function E:IsNextBot() return false end
function E:IsWeapon() return false end
function E:Health() return 0 end
function E:GetClass() return self.__class end
function E:EntIndex() return self.__id or 0 end
function E:GetForward() return self.__ang:Forward() end
function E:GetRight() return self.__ang:Right() end
function E:GetUp() return self.__ang:Up() end
function E:SetPos(v) self.__pos = Vector(v.x, v.y, v.z) end
function E:GetPos() return self.__pos end
E.WorldSpaceCenter = E.GetPos
function E:SetAngles(a) self.__ang = Angle(a.p, a.y, a.r) end
function E:GetAngles() return self.__ang end
function E:SetModel(m) self.__model = m end
function E:GetModel() return self.__model end
function E:SetOwner(o) self.__owner = o end
function E:GetOwner() return self.__owner or NULL end
function E:SetBodygroup(i, v) self.__body = { i, v } end
function E:GetVelocity() return self.__vel end
function E:EmitSound(n) emit('sound', { name = tostring(n) }) end
function E:NextThink(t) self.__nextThink = t end
function E:Remove() self.__null = true end
function E:Activate() end
function E:PhysicsInit() self.__physics = true end
E.PhysicsInitSphere, E.PhysicsInitBox = E.PhysicsInit, E.PhysicsInit
function E:GetPhysicsObject()
  local e = self
  return setmetatable({
    IsValid = function() return not rawget(e, '__null') end,
    SetVelocity = function(_, v) e.__vel = Vector(v.x, v.y, v.z) end,
    AddVelocity = function(_, v) e.__vel = e.__vel + v end,
    GetVelocity = function() return e.__vel end,
    AddAngleVelocity = function(_, v) e.__spin = e.__spin + v end,
    ApplyForceCenter = function(_, v) e.__vel = e.__vel + v * 0.2 end,
  }, { __index = function() return function() end end })
end
for _, name in ipairs({ 'SetMoveType', 'SetSolid', 'SetCollisionGroup', 'SetRenderMode', 'SetRenderFX', 'SetColor', 'SetMaterial', 'DrawShadow', 'SetUseType', 'SetGravity', 'TakeDamageInfo', 'SetModelScale', 'SetSkin' }) do
  E[name] = function() end
end
local function netDefault(kind)
  if kind == 'Bool' then return false end
  if kind == 'String' then return '' end
  return 0
end
function E:NetworkVar(kind, _, name)
  local value = netDefault(kind)
  self['Set' .. name] = function(_, v) value = v end
  self['Get' .. name] = function() return value end
end

local function nwvars(object)
  local values = {}
  for _, kind in ipairs({ 'Bool', 'Float', 'Int', 'String', 'Entity', 'Vector' }) do
    local fallback = ({ Bool = false, Float = 0, Int = 0, String = '' })[kind]
    object['SetNW' .. kind] = function(_, k, v) values[k] = v end
    object['GetNW' .. kind] = function(_, k, d) if values[k] ~= nil then return values[k] end if d ~= nil then return d end return fallback end
  end
end

local pictures = {}
local function entityClass(class)
  if classes[class] ~= nil then return classes[class] end
  local found, folder = false, __folder
  __folder = 'lua/entities/' .. class .. '/'
  for _, path in ipairs({ 'lua/entities/' .. class .. '.lua', 'lua/entities/' .. class .. '/shared.lua', 'lua/entities/' .. class .. '/init.lua' }) do
    local source = __sources[path]
    if source then
      if not found then ENT, found = {}, true end
      pictures[class] = pictures[class] or source:match('Material%s*%(%s*["\']([^"\']+%.png)["\']')
      local chunk, err = load(source, '@' .. path, 't')
      local ok, failure = pcall(chunk or error, err)
      if not ok then emit('error', { name = 'entity ' .. class .. ': ' .. tostring(failure) }) end
    end
  end
  classes[class] = found and ENT or false
  ENT, __folder = nil, folder
  return classes[class]
end

ents = {}
function ents.Create(name)
  local class = string.lower(tostring(name))
  if class == 'env_explosion' then
    local x = { __pos = Vector() }
    return setmetatable(x, { __index = function(_, k)
      if k == 'SetPos' then return function(_, v) x.__pos = v end end
      if k == 'Fire' then return function(_, input) if input == 'Explode' then emit('burst', { name = 'explosion', pos = xyz(x.__pos) }) end end end
      return function() end
    end })
  end
  local def = entityClass(class)
  if not def and class ~= 'prop_physics' then unsupported('entity class ' .. class); return NULL end
  if #entities >= 40 then return NULL end
  entityIds = entityIds + 1
  local e = { __id = entityIds, __class = class, __pos = Vector(), __ang = Angle(), __vel = Vector(), __spin = Vector(), __physics = class == 'prop_physics' }
  setmetatable(e, { __index = function(_, k)
    local v
    if def then v = def[k] end
    if v == nil then v = E[k] end
    if v == nil and type(k) == 'string' and (k:match('^Set%u') or k:match('^Get%u') or k:match('^Phys%u') or k:match('^Enable%u')) then return missing('Entity:' .. k) end
    return v
  end })
  nwvars(e)
  function e:Spawn()
    entities[#entities + 1] = self
    if def and def.SetupDataTables then self:SetupDataTables() end
    if def and def.Initialize then self:Initialize() end
  end
  return e
end
function SafeRemoveEntity(e) if IsValid(e) and e.__id then e:Remove() end end
function SafeRemoveEntityDelayed(e, d) if IsValid(e) then e.__removeAt = now + d end end

local World = setmetatable({ __class = 'worldspawn' }, { __index = E })
function game.GetWorld() return World end

function DamageInfo()
  local values = {}
  return setmetatable({}, { __index = function(_, k)
    if k:sub(1, 3) == 'Set' then return function(_, v) values[k:sub(4)] = v end end
    if k:sub(1, 3) == 'Get' then return function() return values[k:sub(4)] or 0 end end
    return function() end
  end })
end

local function guardEntity(e, method, ...)
  local ok, err = pcall(e[method], e, ...)
  if not ok then
    local text = e.__class .. ':' .. method .. ': ' .. tostring(err)
    if not reported[text] then reported[text] = true; emit('error', { name = text }) end
  end
end

-- Gravity and a flat floor; there is no other collision.
local function simulate(dt)
  for i = #entities, 1, -1 do
    local e = entities[i]
    if not rawget(e, '__null') and e.__physics and not e.__resting then
      local vel = e.__vel - Vector(0, 0, 600 * dt)
      local pos = e.__pos + vel * dt
      local spin = e.__spin
      e.__ang = Angle(e.__ang.p + spin.x * dt, e.__ang.y + spin.y * dt, e.__ang.r + spin.z * dt)
      if pos.z <= floorZ + 3 then
        pos.z = floorZ + 3
        local impact = vel
        vel = Vector(vel.x * 0.45, vel.y * 0.45, -vel.z * 0.2)
        e.__spin = spin * 0.4
        if vel:Length() < 40 then vel, e.__spin, e.__resting = Vector(), Vector(), true end
        e.__pos, e.__vel = pos, vel
        if e.PhysicsCollide and impact.z < -40 then
          guardEntity(e, 'PhysicsCollide', { HitEntity = World, HitPos = Vector(pos.x, pos.y, floorZ), OurOldVelocity = impact, HitNormal = Vector(0, 0, -1), Speed = impact:Length() })
        end
      else
        e.__pos, e.__vel = pos, vel
      end
    end
    if entityMode and not rawget(e, '__null') then
      local d = e.__pos - (LocalPlayer():GetPos())
      local near = LocalPlayer():Health() > 0 and d:Length2D() < 40 and d.z > -16 and d.z < 80
      -- Walking into an entity stands in for the Use key, which phones do not have.
      if near and not e.__touching then
        if e.StartTouch then guardEntity(e, 'StartTouch', LocalPlayer()) end
        if e.Use then guardEntity(e, 'Use', LocalPlayer(), LocalPlayer(), 1, 1) end
      end
      if near and e.Touch and not rawget(e, '__null') then guardEntity(e, 'Touch', LocalPlayer()) end
      e.__touching = near
    end
    if not rawget(e, '__null') and e.Think and now >= (e.__nextThink or 0) then guardEntity(e, 'Think') end
    if e.__removeAt and now >= e.__removeAt then e.__null = true end
    if rawget(e, '__null') then table.remove(entities, i) end
  end
end

local function entityStates()
  local out = {}
  for _, e in ipairs(entities) do
    if e.__model or entityMode then
      out[#out + 1] = { id = e.__id, model = e.__model or '', pos = xyz(e.__pos), vel = xyz(e.__vel), ang = { e.__ang.p, e.__ang.y, e.__ang.r }, body = e.__body, sprite = pictures[e.__class] }
    end
  end
  return out
end

-- Effects --------------------------------------------------------------------
local effects, particles = {}, nil
function EffectData()
  local values = {}
  return setmetatable({}, { __index = function(_, k)
    local verb, key = k:sub(1, 3), k:sub(4)
    if verb == 'Set' then return function(_, v) values[key] = v end end
    if verb == 'Get' then return function()
      if values[key] ~= nil then return values[key] end
      if key == 'Origin' or key == 'Start' or key == 'Normal' then return Vector() end
      if key == 'Angles' then return Angle() end
      if key == 'Entity' then return NULL end
      return 1 end end
    return function() end
  end })
end
local function noop() end
local function particle(material, pos)
  local p = { m = tostring(material), p = xyz(pos or Vector()), v = { 0, 0, 0 }, g = { 0, 0, 0 }, life = 1, s0 = 4, s1 = 4, c = { 255, 255, 255 }, a = 255 }
  local set = {
    SetVelocity = function(_, v) p.v = xyz(v) end, SetGravity = function(_, v) p.g = xyz(v) end,
    SetDieTime = function(_, n) p.life = n end, SetStartSize = function(_, n) p.s0 = n end,
    SetEndSize = function(_, n) p.s1 = n end, SetStartAlpha = function(_, n) p.a = n end,
    SetColor = function(_, r, g, b) if type(r) == 'table' then r, g, b = r.r, r.g, r.b end p.c = { r, g, b } end }
  if particles and #particles < 60 then particles[#particles + 1] = p end
  return setmetatable({}, { __index = function(_, k) return set[k] or noop end })
end
function ParticleEmitter()
  return setmetatable({ Add = function(_, m, pos) return particle(m, pos) end }, { __index = function() return noop end })
end
local function effectClass(name)
  if effects[name] ~= nil then return effects[name] end
  local folder = __folder
  local path = 'lua/effects/' .. name .. '.lua'
  if not __sources[path] then path = 'lua/effects/' .. name .. '/init.lua' end
  local found = false
  if __sources[path] then
    __folder, EFFECT = 'lua/effects/' .. name .. '/', {}
    local chunk, err = load(__sources[path], '@' .. path, 't')
    local ok, failure = pcall(chunk or error, err)
    if ok then found = EFFECT else emit('error', { name = 'effect ' .. name .. ': ' .. tostring(failure) }) end
    EFFECT, __folder = nil, folder
  end
  effects[name] = found
  return found
end
function util.Effect(name, data)
  name = string.lower(tostring(name))
  local def = effectClass(name)
  if not def then emit('burst', { name = name, pos = xyz(data and data:GetOrigin() or Vector()) }); return end
  local self = setmetatable({}, { __index = function(_, k)
    if def[k] ~= nil then return def[k] end
    if type(k) == 'string' and k:match('^Set%u') then return noop end
  end })
  particles = {}
  local ok, err = pcall(self.Init or noop, self, data or EffectData())
  if not ok then emit('error', { name = 'effect ' .. name .. ': ' .. tostring(err) }) end
  if #particles > 0 then emit('particles', { list = particles }) end
  particles = nil
end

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
function P:GetActiveWeapon() return P.holding and SWEP or NULL end
function P:GetWeapon(class) return class == SWEP.ClassName and not SWEP.__stripped and SWEP or NULL end
function P:HasWeapon(class) return class == SWEP.ClassName and not SWEP.__stripped end
function P:StripWeapon(class) if class == SWEP.ClassName and not SWEP.__stripped then SWEP.__stripped = true; emit('strip') end end
function P:GetPreviousWeapon() return NULL end
function P:SelectWeapon() end
function P:GetObserverMode() return 'OBS_MODE_NONE' end
function P:GetClass() return 'player' end
function P:IsNextBot() return false end
function P:IsWeapon() return false end
function P:IsDormant() return false end
function P:WorldSpaceCenter() return self:GetPos() + Vector(0, 0, 36) end
function P:EmitSound(n) emit('sound', { name = tostring(n) }) end
function P:ScreenFade() emit('flash') end
function P:TakeDamageInfo(d) self:SetHealth(self.hp - d:GetDamage()) end
function P:TakeDamage(n) self:SetHealth(self.hp - n) end
function P:GetInternalVariable() return nil end
function P:LagCompensation() end
function P:SetAnimation() end
function P:ViewPunch() end
function P:MuzzleFlash() end
P.keys, P.pressed, P.released, P.holding = {}, {}, {}, true
function P:KeyDown(k) return P.keys[k] == true end
function P:KeyPressed(k) return P.pressed[k] == true end
function P:KeyReleased(k) return P.released[k] == true end
nwvars(P)
player = setmetatable({ GetAll = function() return { P } end }, { __index = function(_, k) return missing('player.' .. k) end })
function ents.FindInSphere(pos, radius)
  local out = {}
  if P:WorldSpaceCenter():Distance(pos) <= radius then out[1] = P end
  for _, e in ipairs(entities) do if e.__pos:Distance(pos) <= radius then out[#out + 1] = e end end
  return out
end
function P:FireBullets(b) emit('bullet', { damage = tonumber(b.Damage) or 0, count = tonumber(b.Num) or 1, spread = b.Spread and b.Spread.x or 0 }) end
function P:GetViewModel()
  return setmetatable({
    LookupSequence = function(_, n) return n end,
    IsValid = function() return true end,
    SendViewModelMatchingSequence = function(_, n) emit('animation', { name = tostring(n) }) end,
    SequenceDuration = function(_, n) return __durations[string.lower(tostring(n))] or 0.5 end, GetPlaybackRate = function() return 1 end,
    GetSequence = function() return 0 end, SetPlaybackRate = function() end, SetBodygroup = function() end },
    { __index = function(_, k) return missing('ViewModel:' .. k) end })
end
function P:GetAmmoCount() return SWEP.__reserve or 0 end
function P:RemoveAmmo(n) SWEP.__reserve = math.max(0, (SWEP.__reserve or 0) - n) end
function P:GiveAmmo(n, kind)
  if entityMode then emit('ammo', { count = tonumber(n) or 0, name = tostring(kind) }) return end
  SWEP.__reserve = (SWEP.__reserve or 0) + n
end
function P:Give(class) emit('give', { class = string.lower(tostring(class)) }) end
function P:SetAmmo(n) SWEP.__reserve = n end
setmetatable(P, { __index = function(_, k)
  if type(k) == 'string' and k:match('^%u') then return missing('Player:' .. k) end end })
function LocalPlayer() return P end

-- weapon_base ----------------------------------------------------------------
local W = {}
function W:GetOwner() return P end
function W:GetClass() return self.ClassName end
function W:IsWeapon() return true end
function W:EntIndex() return 1 end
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
function W:NetworkVar(kind, _, name)
  local value = netDefault(kind)
  self['Set' .. name] = function(_, v) value = v end
  self['Get' .. name] = function() return value end
end
function W:IsValid() return true end

SWEP = { Primary = {}, Secondary = {} }
weapons = { Register = function(def, name) SWEP = def; SWEP.ClassName = name end, GetStored = function() return SWEP end }

for _, name in ipairs({ 'render', 'surface', 'draw', 'vgui', 'cam', 'concommand', 'constraint', 'physenv', 'file', 'http', 'sql', 'input', 'gui', 'team', 'engine', 'ParticleEffect' }) do
  _G[name] = missing(name)
end
util = setmetatable(util, { __index = function(_, k) return missing('util.' .. k) end })
setmetatable(_G, { __index = function(_, k)
  if type(k) == 'string' and k:match('^[%u%d_]+$') and #k > 2 and k ~= 'SWEP' then return k end end })

-- Host entry points -----------------------------------------------------------
local escapes = { ['"'] = '\\"', ['\\'] = '\\\\' }
local function quote(s) return '"' .. (s:gsub('[%c\\"]', function(c) return escapes[c] or ' ' end)) .. '"' end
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
    automatic = SWEP.Primary.Automatic == true, next = SWEP.__next1,
    ents = entityStates(), holdType = SWEP.__holdtype or '' }
  events = {}
  local text = json(out)
  return (text:gsub('"events":{}', '"events":[]'):gsub('"ents":{}', '"ents":[]'))
end

function __setup(t, durations)
  now = t
  for name, seconds in string.gmatch(durations, '([^=;]+)=([%d%.]+)') do __durations[name] = tonumber(seconds) end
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
  return state()
end

local last
function __spawn(class, x, y, z)
  entityMode = true
  local e = ents.Create(class)
  if IsValid(e) then
    e:SetPos(Vector(x, y, z))
    guardEntity(e, 'Spawn')
  end
  return state()
end

function __step(t, hp, down1, press1, press2, pressR, down2, downR, active, x, y, z, ax, ay, az, floor, give)
  if give > 0 then SWEP.__reserve = (SWEP.__reserve or 0) + give end
  local dt = math.min(t - (last or t), 0.1)
  last, now, P.hp, floorZ = t, t, hp, floor
  P.pos, P.aim, P.holding = Vector(x, y, z), Vector(ax, ay, az), active and not SWEP.__stripped
  local held = P.keys
  P.keys = { IN_ATTACK = down1 or press1, IN_ATTACK2 = down2 or press2, IN_RELOAD = downR or pressR }
  P.released = {}
  for k, was in pairs(held) do P.released[k] = was and not P.keys[k] or nil end
  P.pressed = { IN_ATTACK = press1, IN_ATTACK2 = press2, IN_RELOAD = pressR }
  for i = #timers, 1, -1 do
    local job = timers[i]
    if job and now >= job.at then
      if job.left and job.left > 1 then job.left, job.at = job.left - 1, now + job.d else table.remove(timers, i) end
      guard('timer', job.f)
    end
  end
  if P.holding then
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
  end
  simulate(dt)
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
  // Autorun scripts register sounds and ammo; one that fails must not stop the weapon.
  for (const path of [...sources.keys()].sort()) {
    if (/^lua\/autorun\/(server\/)?[^/]+\.lua$/.test(path)) run(sources.get(path), path);
  }

  const isEntity = target.startsWith('lua/entities/');
  const className = target.split('/').pop().replace(/\.lua$/, '');
  const entry = isEntity ? [] : single ? [target]
    : [sources.has(base + 'init.lua') ? base + 'init.lua' : base + 'shared.lua'].filter((path) => sources.has(path));
  if (!isEntity && !entry.length) throw new Error('No init.lua or shared.lua in ' + target);
  // Server init normally include()s shared.lua itself; load it first if it does not.
  if (!single && !isEntity && entry[0].endsWith('init.lua') && sources.has(base + 'shared.lua')
      && !/include\s*\(\s*["']shared\.lua/i.test(sources.get(entry[0]))) entry.unshift(base + 'shared.lua');

  const errors = [];
  for (const path of entry) {
    const error = run(sources.get(path), path);
    if (error) errors.push(error.slice(0, 240));
  }
  if (errors.length) throw new Error('SWEP script failed to load: ' + errors.join(' | '));

  // The class name is the file or folder name, as GMod registers it.
  lua.lua_getglobal(L, to_luastring('SWEP'));
  lua.lua_pushstring(L, to_luastring(target.split('/').pop().replace(/\.lua$/, '')));
  lua.lua_setfield(L, -2, to_luastring('ClassName'));
  lua.lua_settop(L, 0);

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
  const setup = (now, durations) => call('__setup', [now,
    Object.entries(durations).map(([name, seconds]) => name.replace(/[=;]/g, '') + '=' + Number(seconds).toFixed(3)).join(';')]);
  const spawn = (position) => call('__spawn', [className, ...position]);
  return { metadata, call, setup, spawn, isEntity };
}

self.onmessage = async (event) => {
  const message = event.data || {};
  try {
    if (message.type === 'init') {
      runtime = await buildRuntime(message.files || [], message.folder || '');
      self.postMessage({ id: message.id, ok: true, metadata: runtime.metadata });
    } else if (runtime && message.type === 'spawn') {
      self.postMessage({ id: message.id, ok: true, ...JSON.parse(runtime.spawn(message.position)) });
    } else if (runtime && ['setup', 'step', 'invoke'].includes(message.type)) {
      const eye = message.eye || [0, 0, 64], aim = message.aim || [1, 0, 0];
      const text = message.type === 'setup' ? runtime.setup(message.now || 0, message.durations || {})
        : message.type === 'step'
        ? runtime.call('__step', [message.now, message.health, !!message.down1, !!message.press1, !!message.press2, !!message.pressR,
          !!message.down2, !!message.downR, message.active !== false, ...eye, ...aim, message.floor || 0, message.give || 0])
        : runtime.call('__invoke', [message.method]);
      self.postMessage({ id: message.id, ok: true, ...JSON.parse(text) });
    }
  } catch (error) {
    self.postMessage({ id: message.id, ok: false, error: String(error?.message || error).slice(0, 500) });
  }
};

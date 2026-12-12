// Restricted Lua worker. No DOM, network, storage, or JavaScript interop is exposed to addon code.
let runtime = null;

async function getFengari() {
  if (!self.fengari) {
    self.window=self;
    const url='https://cdn.jsdelivr.net/npm/fengari-web@0.1.4/dist/fengari-web.js';
    const response=await fetch(url,{mode:'cors',cache:'force-cache'});
    if(!response.ok)throw new Error('Could not download Fengari browser runtime ('+response.status+').');
    const source=await response.text();
    const blobUrl=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
    try{importScripts(blobUrl);}finally{URL.revokeObjectURL(blobUrl);}
  }
  if (!self.fengari) throw new Error('Fengari browser runtime did not initialize.');
  return self.fengari;
}

function safeString(value, fallback = '') {
  return typeof value === 'string' ? value.slice(0, 300) : fallback;
}

async function buildRuntime(files, folder) {
  const fengari = await getFengari();
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);

  // Remove host-facing libraries and dynamic module loading. The worker itself
  // has no DOM or browser bridge, and the parent can terminate it on timeout.
  for (const name of ['io', 'os', 'debug', 'package', 'dofile', 'loadfile', 'require']) {
    lua.lua_pushnil(L);
    lua.lua_setglobal(L, to_luastring(name));
  }

  const sourceMap = new Map();
  for (const file of files) {
    const normalized = String(file.path).replace(/\\/g, '/').toLowerCase();
    sourceMap.set(normalized, file.source);
    sourceMap.set(normalized.split('/').pop(), file.source);
  }
  const prefix = folder.toLowerCase().replace(/\\/g, '/').replace(/\/$/, '') + '/';
  const ordered = files.filter(file => {
    const path = String(file.path).replace(/\\/g, '/').toLowerCase();
    return path.startsWith(prefix) && path.endsWith('.lua');
  }).sort((a, b) => {
    const rank = path => /\/shared\.lua$/i.test(path) ? 0 : /\/init\.lua$/i.test(path) ? 1 : /\/cl_init\.lua$/i.test(path) ? 2 : 3;
    return rank(a.path) - rank(b.path);
  });

  const prelude = `
    SERVER = false; CLIENT = true; GAMEMODE = {};
    SWEP = { Primary = {}, Secondary = {} };
    __gmod_events = {};
    function AddCSLuaFile(...) end
    function include(path)
      local source = __gmod_sources[string.lower(string.gsub(path, "\\\\", "/"))]
      if not source then return nil end
      local chunk, err = load(source, "@" .. tostring(path))
      if not chunk then error(err) end
      return chunk()
    end
    function IsValid(value) return value ~= nil and value ~= false end
    function CurTime() return os and os.clock and os.clock() or 0 end
    function FrameTime() return 0.016 end
    function Color(r,g,b,a) return {r=r,g=g,b=b,a=a or 255} end
    function Vector(x,y,z) return {x=x or 0,y=y or 0,z=z or 0} end
    function Angle(p,y,r) return {p=p or 0,y=y or 0,r=r or 0} end
    util = { AddNetworkString=function() end, Effect=function(name,data) table.insert(__gmod_events,{type="effect",name=tostring(name)}) end }
    hook = { Add=function() end, Remove=function() end, Run=function() end }
    timer = { Simple=function() end, Create=function() end, Remove=function() end, Exists=function() return false end }
    sound = { Add=function() end }
    scripted_ents = { Register=function() end }
    weapons = { Register=function(def,name) SWEP=def; SWEP.ClassName=name end, GetStored=function() return SWEP end }
    ents = { Create=function(class) table.insert(__gmod_events,{type="entity",class=tostring(class)}); return {Spawn=function() end,Activate=function() end,SetPos=function() end,SetAngles=function() end,Remove=function() end} end }
    function SWEP:EmitSound(name) table.insert(__gmod_events,{type="sound",name=tostring(name)}) end
    function SWEP:SendWeaponAnim(name) table.insert(__gmod_events,{type="animation",name=tostring(name)}) end
    function SWEP:TakePrimaryAmmo(amount) self._clip = math.max(0,(self._clip or self.Primary.ClipSize or 0)-(amount or 1)) end
    function SWEP:Clip1() return self._clip or self.Primary.ClipSize or 0 end
    function SWEP:SetClip1(value) self._clip = value end
    function SWEP:SetNextPrimaryFire(value) self._nextPrimary = value end
    function SWEP:SetNextSecondaryFire(value) self._nextSecondary = value end
    function SWEP:GetOwner() return {GetShootPos=function() return Vector(0,1.6,0) end, GetAimVector=function() return Vector(0,0,-1) end, EyePos=function() return Vector(0,1.6,0) end, GetActiveWeapon=function() return SWEP end} end
    function SWEP:ShootBullet(damage, count, spread) table.insert(__gmod_events,{type="bullet",damage=tonumber(damage) or 0,count=tonumber(count) or 1,spread=tonumber(spread) or 0}) end
    function SWEP:DefaultReload() table.insert(__gmod_events,{type="reload"}) end
    function SWEP:PrimaryAmmoType() return self.Primary.Ammo or "none" end
    function SWEP:SecondaryAmmoType() return self.Secondary.Ammo or "none" end
    function SWEP:OwnerChanged() end
    __gmod_sources = {}
  `;
  const sourceEntries = Array.from(sourceMap, ([path, source]) => ({ path, source }));
  // Pass file sources through a JSON literal generated by the trusted worker host.
  const bootstrap = prelude + '\n__gmod_sources = {}';
  let status = lauxlib.luaL_dostring(L, to_luastring(bootstrap));
  if (status !== lua.LUA_OK) throw new Error('Lua sandbox setup failed: ' + to_jsstring(lua.lua_tostring(L, -1)));
  lua.lua_getglobal(L, to_luastring('__gmod_sources'));
  for (const file of sourceEntries) {
    lua.lua_pushstring(L, to_luastring(file.path));
    lua.lua_pushstring(L, to_luastring(file.source));
    lua.lua_settable(L, -3);
  }
  lua.lua_settop(L, 0);

  const errors = [];
  for (const file of ordered) {
    const path = String(file.path).replace(/\\/g, '/').toLowerCase();
    if (/\/(shared|init|cl_init)\.lua$/i.test(path) || ordered.length <= 3) {
      status = lauxlib.luaL_dostring(L, to_luastring(file.source));
      if (status !== lua.LUA_OK) {
        errors.push(path + ': ' + to_jsstring(lua.lua_tostring(L, -1)).slice(0, 240));
        lua.lua_settop(L, 0);
      }
    }
  }

  const readField = (tableName, fieldName) => {
    lua.lua_getglobal(L, to_luastring(tableName));
    lua.lua_getfield(L, -1, to_luastring(fieldName));
    const type = lua.lua_type(L, -1);
    let value = '';
    if (type === lua.LUA_TSTRING) value = to_jsstring(lua.lua_tostring(L, -1));
    else if (type === lua.LUA_TNUMBER) value = String(lua.lua_tonumber(L, -1));
    else if (type === lua.LUA_TBOOLEAN) value = String(lua.lua_toboolean(L, -1));
    lua.lua_settop(L, 0);
    return value;
  };
  const methods = ['Initialize','Deploy','Holster','Think','PrimaryAttack','SecondaryAttack','Reload','DrawHUD'];
  const available = {};
  for (const method of methods) {
    lua.lua_getglobal(L, to_luastring('SWEP'));
    lua.lua_getfield(L, -1, to_luastring(method));
    available[method] = lua.lua_type(L, -1) === lua.LUA_TFUNCTION;
    lua.lua_settop(L, 0);
  }
  const readNestedField = (tableName, parentField, fieldName) => {
    lua.lua_getglobal(L, to_luastring(tableName));
    lua.lua_getfield(L, -1, to_luastring(parentField));
    lua.lua_getfield(L, -1, to_luastring(fieldName));
    const type = lua.lua_type(L, -1);
    let value = '';
    if (type === lua.LUA_TSTRING) value = to_jsstring(lua.lua_tostring(L, -1));
    else if (type === lua.LUA_TNUMBER) value = String(lua.lua_tonumber(L, -1));
    lua.lua_settop(L, 0);
    return value;
  };
  const metadata = {
    printName: safeString(readField('SWEP','PrintName'), folder.split('/').pop().replace(/[_-]/g,' ')),
    category: safeString(readField('SWEP','Category')),
    base: safeString(readField('SWEP','Base')),
    holdType: safeString(readField('SWEP','HoldType')),
    viewModel: safeString(readField('SWEP','ViewModel')),
    worldModel: safeString(readField('SWEP','WorldModel')),
    primaryAmmo: safeString(readNestedField('SWEP','Primary','Ammo')),
    clipSize: Number(readNestedField('SWEP','Primary','ClipSize')) || 0,
    methods: available,
    errors
  };
  return { L, lua, lauxlib, to_luastring, to_jsstring, metadata };
}

function invoke(method) {
  const { L, lua, lauxlib, to_luastring, to_jsstring } = runtime;
  lua.lua_getglobal(L, to_luastring('SWEP'));
  const tableIndex = lua.lua_gettop(L);
  lua.lua_getfield(L, tableIndex, to_luastring(method));
  if (lua.lua_type(L, -1) !== lua.LUA_TFUNCTION) {
    lua.lua_settop(L, 0);
    return { ok: false, error: method + ' is not defined.' };
  }
  lua.lua_pushvalue(L, tableIndex);
  const status = lua.lua_pcall(L, 1, 0, 0);
  if (status !== lua.LUA_OK) {
    const error = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_settop(L, 0);
    return { ok: false, error: error.slice(0, 400), events: [] };
  }
  lua.lua_getglobal(L, to_luastring('__gmod_events'));
  const count = lua.lua_rawlen(L, -1);
  const events = [];
  for (let i = 1; i <= count; i++) {
    lua.lua_geti(L, -1, i);
    const type = lua.lua_type(L, -1);
    if (type === lua.LUA_TTABLE) {
      const event = {};
      for (const key of ['type','name','class','damage','count','spread']) {
        lua.lua_getfield(L, -1, to_luastring(key));
        const valueType = lua.lua_type(L, -1);
        if (valueType === lua.LUA_TSTRING) event[key] = to_jsstring(lua.lua_tostring(L, -1));
        else if (valueType === lua.LUA_TNUMBER) event[key] = lua.lua_tonumber(L, -1);
        lua.lua_pop(L, 1);
      }
      events.push(event);
    }
    lua.lua_pop(L, 1);
  }
  lua.lua_settop(L, 0);
  // Clear events after each call.
  lauxlib.luaL_dostring(L, to_luastring('for i = #__gmod_events, 1, -1 do __gmod_events[i] = nil end'));
  return { ok: true, events };
}

self.onmessage = async event => {
  const message = event.data || {};
  try {
    if (message.type === 'init') {
      runtime = await buildRuntime(message.files || [], message.folder || '');
      self.postMessage({ id: message.id, ok: true, metadata: runtime.metadata });
    } else if (message.type === 'invoke' && runtime) {
      self.postMessage({ id: message.id, ...invoke(message.method) });
    }
  } catch (error) {
    self.postMessage({ id: message.id, ok: false, error: String(error?.message || error).slice(0, 500) });
  }
};

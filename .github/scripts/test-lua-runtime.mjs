import { chromium } from 'playwright';

const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://127.0.0.1:4173/lua-runtime-test.html',{waitUntil:'load'});
 const result=await page.evaluate(async()=>{
  const {loadLuaSWEP}=await import('./src/lua-runtime.js');
  const source=[
   'SWEP.PrintName = "CI Lua Test"',
   'SWEP.Category = "Testing"',
   'SWEP.Primary = { Ammo = "none", ClipSize = 6 }',
   'function SWEP:PrimaryAttack() self:ShootBullet(23, 1, 0.01); self:EmitSound("test.fire") end',
   'function SWEP:SecondaryAttack() self:SendWeaponAnim("ACT_VM_SECONDARYATTACK") end',
   'function SWEP:Reload() self:DefaultReload() end'
  ].join('\n');
  const addon={files:[{path:'lua/weapons/weapon_ci_test/shared.lua',data:new TextEncoder().encode(source).buffer}]};
  const runtime=await loadLuaSWEP(addon,'lua/weapons/weapon_ci_test');
  const metadata=runtime.metadata;
  const events=await runtime.invoke('PrimaryAttack');
  runtime.dispose();
  return {metadata,events};
 });
 if(!result.metadata.methods.PrimaryAttack)throw new Error('PrimaryAttack was not registered by the Lua VM.');
 if(!result.metadata.methods.SecondaryAttack)throw new Error('SecondaryAttack was not registered by the Lua VM.');
 if(!result.events.some(event=>event.type==='bullet'&&event.damage===23))throw new Error('PrimaryAttack did not produce the expected browser bullet event.');
 if(!result.events.some(event=>event.type==='sound'&&event.name==='test.fire'))throw new Error('PrimaryAttack did not produce the expected sound event.');
 const addons=await page.evaluate(async()=>{
  const {loadLuaSWEP}=await import('./src/lua-runtime.js');
  const {describeAddon,spawnableEntities}=await import('./src/addon-report.js');
  const file=(path,source)=>({path,data:new TextEncoder().encode(source).buffer});
  const files=[
   file('lua/autorun/sounds.lua','sound.Add({ name = "Test.Zap", sound = "weapons/zap.wav" })'),
   file('lua/weapons/weapon_zap.lua','function SWEP:PrimaryAttack() self:EmitSound("Test.Zap"); local d = EffectData(); d:SetOrigin(Vector(1,2,3)); util.Effect("zap", d); util.Effect("Explosion", d) end'),
   file('lua/effects/zap/init.lua','function EFFECT:Init(d) local e = ParticleEmitter(d:GetOrigin()); for i = 1, 3 do local p = e:Add("sprites/x", d:GetOrigin()); p:SetVelocity(Vector(0,0,10)); p:SetDieTime(2) end; e:Finish() end'),
   file('lua/entities/sent_med/shared.lua','ENT.PrintName = "Med"\nENT.Spawnable = true'),
   file('lua/entities/sent_med/init.lua','include("shared.lua")\nfunction ENT:Use(ply) ply:SetHealth(ply:Health() + 25); ply:GiveAmmo(5, "Pistol"); ply:Give("weapon_zap"); self:Remove() end'),
   file('lua/entities/sent_broken.lua','ENT.Spawnable = true\ninclude("gone.lua")'),
   {path:'models/x.mdl',data:new ArrayBuffer(4)},
  ];
  const weapon=await loadLuaSWEP({files},'lua/weapons/weapon_zap.lua');
  const fired=await weapon.invoke('PrimaryAttack');weapon.dispose();
  const entity=await loadLuaSWEP({files},'lua/entities/sent_med');
  const spawned=await entity.spawn([500,0,16]);
  const base={health:50,active:true,eye:[0,0,64],aim:[1,0,0],floor:0};
  const away=await entity.step({...base,now:1});
  const onIt=await entity.step({...base,now:2,eye:[500,0,64]});
  entity.dispose();
  return {fired,spawned,away,onIt,report:describeAddon({files}),menu:spawnableEntities(files)};
 });
 const expect=(ok,what)=>{if(!ok)throw new Error(what+': '+JSON.stringify(addons));};
 const of=(events,type)=>events.find(event=>event.type===type);
 expect(of(addons.fired,'sound')?.name==='weapons/zap.wav','sound script name not resolved');
 expect(of(addons.fired,'particles')?.list.length===3,'custom effect made no particles');
 expect(of(addons.fired,'burst')?.name==='explosion','stock effect not reported');
 expect(addons.spawned.ents.length===1&&addons.away.health===50&&addons.away.ents.length===1,'entity did not spawn or was used from afar');
 expect(addons.onIt.health===75&&addons.onIt.ents.length===0,'pickup did not heal and disappear');
 expect(of(addons.onIt.events,'ammo')?.count===5&&of(addons.onIt.events,'give')?.class==='weapon_zap','pickup did not give ammo and weapon');
 expect(addons.menu.sent_med?.name==='Med'&&addons.menu.sent_broken,'spawn menu entries wrong');
 expect(/1 weapon · 2 entities · 1 effect · 1 model/.test(addons.report)&&/Missing: x\.vvd \.vtx, gone\.lua/.test(addons.report),'content report wrong');
 console.log('ADDON ENTITY/EFFECT/REPORT PASS',addons.report);
 const nyan=await page.evaluate(async()=>{
  const {loadLuaSWEP}=await import('./src/lua-runtime.js');
  const file=(path,source)=>({path,data:new TextEncoder().encode(source).buffer});
  const weapon=await loadLuaSWEP({files:[
   file('lua/weapons/weapon_t.lua','resource.AddWorkshop("1"); game.AddAmmoType({}); SWEP.Kind = WEAPON_EQUIP2\nif GAMEMODE.Name == "x" then end\nfunction SWEP:PrimaryAttack() timer.Destroy("a" .. self:EntIndex()); local e = ents.Create("bomb"); e:SetPos(Vector(200,0,64)); e:Spawn(); self.s = CreateSound(self.Owner, "a.wav"); self.s:Play(); self.s:ChangeVolume(0) end'),
   file('lua/entities/bomb.lua','local m = Material("x/cat.png")\nfunction ENT:Initialize() self:SetModel("models/x.mdl"); self:PhysicsInitSphere(6); self:GetPhysicsObject():AddVelocity(self:GetForward() * 100) end'),
  ]},'lua/weapons/weapon_t.lua');
  const result=await weapon.step({now:1,health:100,active:true,press1:true,down1:true,eye:[0,0,64],aim:[1,0,0],floor:0});
  weapon.dispose();return result;
 });
 if(nyan.ents[0]?.sprite!=='x/cat.png'||!nyan.events.some(e=>e.type==='soundvolume'&&e.volume===0)||nyan.events.some(e=>e.type==='error'))throw new Error('TTT-style weapon failed: '+JSON.stringify(nyan));
 console.log('TTT-STYLE WEAPON PASS');
 if(errors.length)throw new Error('Browser errors: '+errors.join(' | '));
 console.log('LUA SWEP RUNTIME PASS',JSON.stringify(result.metadata));
}finally{await browser.close();}

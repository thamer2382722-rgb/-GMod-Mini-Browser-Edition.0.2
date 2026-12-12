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
  ].join('\\n');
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
 if(errors.length)throw new Error('Browser errors: '+errors.join(' | '));
 console.log('LUA SWEP RUNTIME PASS',JSON.stringify(result.metadata));
}finally{await browser.close();}

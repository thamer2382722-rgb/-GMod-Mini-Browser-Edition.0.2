// Isolated Lua 5.3 runtime for imported Garry's Mod SWEP source.
// Each addon runs in a sandboxed, opaque-origin iframe. Lua never receives the
// game window, Three.js objects, IndexedDB, or a direct parent DOM reference.
const FENGARI_URL='https://github.com/fengari-lua/fengari-web/releases/download/v0.1.4/fengari-web.js';
const activeRuntimes=new Map();
const FRAME_TIMEOUT=12000;

function makeFrame(){
 const frame=document.createElement('iframe');
 frame.setAttribute('sandbox','allow-scripts');
 frame.setAttribute('aria-hidden','true');
 frame.tabIndex=-1;
 frame.style.cssText='position:fixed;width:1px;height:1px;left:-10px;bottom:-10px;border:0;opacity:0;pointer-events:none';
 frame.srcdoc=`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://github.com https://release-assets.githubusercontent.com; connect-src 'none'; img-src data:; style-src 'unsafe-inline';"></head><body><script src="${FENGARI_URL}"></script><script>
(function(){
 const send=(kind,data)=>parent.postMessage({channel:'gmod-lua-runtime',kind,data},'*');
 if(!window.fengari){send('boot-error','Fengari did not load. Check the connection and reload.');return;}
 const boot=String.raw\`
 local js = require("js")
 local SWEP = { Primary = {}, Secondary = {} }
 _G.SWEP = SWEP
 SWEP.EmitSound=function() end
 SWEP.SendWeaponAnim=function() end
 SWEP.SetHoldType=function() end
 SWEP.SetNextPrimaryFire=function() end
 SWEP.SetNextSecondaryFire=function() end
 SWEP.TakePrimaryAmmo=function(self,count) self._clip=math.max(0,(self._clip or self.Primary.ClipSize or 0)-(count or 1)) end
 SWEP.Clip1=function(self) return self._clip or self.Primary.ClipSize or 0 end
 SWEP.SetClip1=function(self,value) self._clip=value end
 SWEP.GetOwner=function() return nil end
 SWEP.ShootBullet=function() print("ShootBullet requested; browser projectile adapter is not connected yet.") end
 _G.CLIENT = false
 _G.SERVER = true
 _G.AddCSLuaFile = function() end
 _G.include = function(path) print("include skipped: " .. tostring(path)); return nil end
 _G.IsValid = function(value) return value ~= nil and value ~= false end
 _G.CurTime = function() return 0 end
 _G.FrameTime = function() return 0.016 end
 _G.RealTime = function() return 0 end
 _G.engine = { TickInterval = function() return 0.015 end }
 _G.game = { GetWorld = function() return nil end }
 _G.util = { AddNetworkString=function() end, PrecacheSound=function() end, Effect=function() end }
 _G.hook = { Add=function() end, Remove=function() end, Run=function() return nil end }
 _G.timer = { Simple=function() end, Create=function() end, Remove=function() end, Exists=function() return false end }
 _G.weapons = { Register=function(definition) if type(definition)=="table" then _G.SWEP=definition end end }
 _G.scripted_ents = { Register=function() end }
 _G.concommand = { Add=function() end }
 _G.resource = { AddFile=function() end }
 _G.print = function(...) local t={} for i=1,select("#",...) do t[#t+1]=tostring(select(i,...)) end js.global.parent:postMessage({channel="gmod-lua-runtime",kind="log",data=table.concat(t," ")}, "*") end
 _G.__GModInvoke = function(name)
   local fn = SWEP and SWEP[name]
   if type(fn)=="function" then
     local ok,err=pcall(fn,SWEP)
     if not ok then print("SWEP "..name.." error: "..tostring(err)) end
     return ok
   end
   return false
 end
 `;
 try{fengari.load(boot,'@gmod-compat.lua')();}catch(error){send('boot-error',String(error));return;}
 window.addEventListener('message',function(event){
   if(event.source!==parent)return;
   if(typeof event.data==='string'&&event.data.startsWith('RESULT|')){
     const p=event.data.split('|');
     send('ready',{name:p[1]||'',category:p[2]||'',base:p[3]||'',methods:p[4]||'',primaryAmmo:p[5]||'',clipSize:Number(p[6]||-1)});
     return;
   }
   if(!event.data||event.data.channel!=='gmod-lua-runtime')return;
   const message=event.data;
   if(message.kind==='run'){
     try{
       for(const script of message.scripts){
         if(typeof script.source!=='string'||script.source.length>1024*1024)continue;
         fengari.load(script.source,'@'+String(script.path||'addon.lua').replace(/[^a-zA-Z0-9_./ -]/g,'_'))();
       }
       fengari.load('if SWEP and type(SWEP.Initialize)=="function" then SWEP:Initialize() end; if SWEP and type(SWEP.Deploy)=="function" then SWEP:Deploy() end','@gmod-startup.lua')();
       const report=String.raw\`
       local names={}
       for key,value in pairs(SWEP or {}) do if type(value)=="function" then names[#names+1]=key end end
       table.sort(names)
       local function clean(value) return tostring(value or ""):gsub("[|\\r\\n]"," ") end
       js.global.parent:postMessage("RESULT|"..clean(SWEP and SWEP.PrintName).."|"..clean(SWEP and SWEP.Category).."|"..clean(SWEP and SWEP.Base).."|"..table.concat(names,",").."|"..clean(SWEP and SWEP.Primary and SWEP.Primary.Ammo).."|"..tostring(tonumber(SWEP and SWEP.Primary and SWEP.Primary.ClipSize) or -1), "*")
       `;
       fengari.load(report,'@gmod-report.lua')();
     }catch(error){send('run-error',String(error));}
   }else if(message.kind==='invoke'&&['PrimaryAttack','SecondaryAttack','Reload','Think'].includes(message.method)){
     try{fengari.load('__GModInvoke("' + message.method + '")','@gmod-call.lua')();}catch(error){send('run-error',String(error));}
   }
 });
 send('booted','Fengari Lua VM ready');
})();
</script></body></html>`;
 document.body.append(frame);
 return frame;
}

export async function loadSWEP(scripts,options={}){
 if(!Array.isArray(scripts)||!scripts.length)throw new Error('No Lua files were found for this SWEP.');
 const total=scripts.reduce((n,s)=>n+(s.source?.length||0),0);
 if(total>3*1024*1024)throw new Error('This SWEP exceeds the 3 MB Lua execution limit.');
 const frame=makeFrame(),id=String(options.id||Date.now());
 let timer;
 try{
  const result=await new Promise((resolve,reject)=>{
   const cleanup=()=>{clearTimeout(timer);window.removeEventListener('message',listener);};
   const listener=event=>{
    if(event.source!==frame.contentWindow||event.data?.channel!=='gmod-lua-runtime')return;
    let {kind,data}=event.data;
    if(typeof event.data==='string'&&event.data.startsWith('RESULT|')){
      const p=event.data.split('|');
      kind='ready';data={name:p[1],category:p[2],base:p[3],methods:p[4],primaryAmmo:p[5],clipSize:Number(p[6])};
    }
    if(kind==='booted'){frame.contentWindow.postMessage({channel:'gmod-lua-runtime',kind:'run',scripts},'*');return;}
    if(kind==='ready'){cleanup();resolve(data);return;}
    if(kind==='boot-error'||kind==='run-error'){cleanup();reject(new Error(String(data||'Lua runtime error')));}
   };
   window.addEventListener('message',listener);
   timer=setTimeout(()=>{cleanup();reject(new Error('Lua execution exceeded 12 seconds. The sandbox was stopped.'));},FRAME_TIMEOUT);
  });
  const old=activeRuntimes.get(id);old?.frame.remove();
  activeRuntimes.set(id,{frame,result});
  return {...result,id,invoke(method){if(!['PrimaryAttack','SecondaryAttack','Reload','Think'].includes(method))return false;frame.contentWindow.postMessage({channel:'gmod-lua-runtime',kind:'invoke',method},'*');return true;}};
 }catch(error){frame.remove();throw error;}
}

export function stopSWEP(id){const runtime=activeRuntimes.get(String(id));if(!runtime)return false;runtime.frame.remove();activeRuntimes.delete(String(id));return true;}

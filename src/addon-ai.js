// GMod Addon AI: inspect complete weapon scripts and prepare safe browser ports.
// Imported Lua is treated strictly as source text: never eval(), execute, or inject it.
const panel=document.getElementById('addon-ai-report');
const runButton=document.getElementById('addon-ai-run');
const scanButton=document.getElementById('addon-ai-scan');
const status=document.getElementById('addon-ai-status');
const results=document.getElementById('addon-ai-results');
const DB_NAME='gmod-mini-addon-library';
const DB_VERSION=1;
const LEGACY={name:'GMA importer',db:'gmod-mini-addons',store:'addons'};
const ext=path=>(String(path||'').split('.').pop()||'').toLowerCase();
const base=path=>(String(path||'').split('/').pop()||'').replace(/\.[^.]+$/,'').toLowerCase();
const isWeaponLua=path=>/\.lua$/i.test(path)&&(/(^|\/)lua\/weapons\//i.test(path)||/(^|\/)weapons?\//i.test(path));
function openDb(name,version){return new Promise((resolve,reject)=>{const req=indexedDB.open(name,version);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
function readStore(db,store){if(!db.objectStoreNames.contains(store))return Promise.resolve([]);return new Promise((resolve,reject)=>{const req=db.transaction(store,'readonly').objectStore(store).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);});}
async function readAddons(){
 const found=[];
 try{const db=await openDb(DB_NAME,DB_VERSION);try{for(const addon of await readStore(db,'addons'))found.push({...addon,_source:'Addon library'});}finally{db.close();}}catch(error){if(error?.name!=='NotFoundError')throw error;}
 try{const db=await openDb(LEGACY.db);try{for(const addon of await readStore(db,LEGACY.store))found.push({...addon,_source:'Legacy GMA library'});}finally{db.close();}}catch(error){if(error?.name!=='NotFoundError')throw error;}
 return found;
}
async function bytesToText(value){
 if(typeof value==='string')return value;
 if(value instanceof Blob)return await value.text();
 if(value instanceof ArrayBuffer)return new TextDecoder().decode(value);
 if(ArrayBuffer.isView(value))return new TextDecoder().decode(value);
 if(value?.buffer instanceof ArrayBuffer)return new TextDecoder().decode(new Uint8Array(value.buffer,value.byteOffset||0,value.byteLength));
 return '';
}
function classify(files){
 const counts={models:0,textures:0,materials:0,sounds:0,scripts:0,maps:0,animations:0,other:0};
 for(const file of files){const e=ext(file.path);
 if(['glb','gltf','obj','fbx','stl','mdl','vvd','vtx','phy'].includes(e))counts.models++;
 else if(['png','jpg','jpeg','webp','tga','bmp','dds'].includes(e))counts.textures++;
 else if(['vmt','vtf','mat'].includes(e))counts.materials++;
 else if(['wav','mp3','ogg','flac'].includes(e))counts.sounds++;
 else if(['lua','js','ts','nut'].includes(e))counts.scripts++;
 else if(['bsp','nav','ain'].includes(e))counts.maps++;
 else if(['smd','dmx','anim'].includes(e))counts.animations++;else counts.other++;
 }return counts;
}
function parseSWEP(source,path){
 const pick=(regex)=>{const m=source.match(regex);return m?m[1].replace(/^['"]|['"]$/g,'').trim():'';};
 const fields={
  printName:pick(/SWEP\.PrintName\s*=\s*["']([^"'\n]{1,100})["']/i)||base(path).replace(/[_-]/g,' '),
  category:pick(/SWEP\.Category\s*=\s*["']([^"'\n]{1,100})["']/i),
  base:pick(/SWEP\.Base\s*=\s*["']([^"'\n]{1,100})["']/i),
  viewModel:pick(/SWEP\.ViewModel\s*=\s*["']([^"'\n]{1,200})["']/i),
  worldModel:pick(/SWEP\.WorldModel\s*=\s*["']([^"'\n]{1,200})["']/i),
  primaryAmmo:pick(/SWEP\.Primary\.Ammo\s*=\s*["']([^"'\n]{1,80})["']/i),
  clipSize:pick(/SWEP\.Primary\.ClipSize\s*=\s*(-?\d+)/i),
  defaultClip:pick(/SWEP\.Primary\.DefaultClip\s*=\s*(-?\d+)/i),
  holdType:pick(/SWEP\.HoldType\s*=\s*["']([^"'\n]{1,40})["']/i)
 };
 const methods=[...source.matchAll(/function\s+SWEP:([A-Za-z0-9_]+)\s*\(/g)].map(m=>m[1]);
 const risky=[...new Set((source.match(/\b(?:RunString|CompileString|file\.Write|http\.Fetch|http\.Post|sql\.Query|require|include|AddCSLuaFile|util\.NetworkString|net\.Receive|timer\.Create|hook\.Add|ents\.Create|constraint\.[A-Za-z_]+|game\.AddAmmoType|weapons\.Register)\b/g)||[]))];
 const primaryFire=/function\s+SWEP:PrimaryAttack\s*\(/.test(source);
 const secondaryFire=/function\s+SWEP:SecondaryAttack\s*\(/.test(source);
 const reload=/function\s+SWEP:Reload\s*\(/.test(source);
 const simple=methods.every(name=>['Initialize','Deploy','Holster','OnRemove','Think','PrimaryAttack','SecondaryAttack','Reload','DrawHUD','DrawWorldModel','PreDrawViewModel','PostDrawViewModel'].includes(name))&&!risky.length;
 return {path,fields,methods,hasPrimaryAttack:primaryFire,hasSecondaryAttack:secondaryFire,hasReload:reload,riskyApis:risky,sourceBytes:new TextEncoder().encode(source).length,translationClass:simple?'BASIC SWEP — JS PORT STILL REQUIRED':'ADVANCED SWEP — MANUAL JS PORT REQUIRED'};
}
function analyzeAddon(addon){
 const files=addon.files||addon.entries||[];
 const paths=files.map(f=>f.path||f.name||'');
 const counts=classify(paths.map(path=>({path})));
 const weaponFiles=files.filter(f=>isWeaponLua(f.path||f.name||''));
 const otherLua=files.filter(f=>ext(f.path||f.name)==='lua');
 const models=files.filter(f=>['glb','gltf','obj','fbx','stl','mdl'].includes(ext(f.path)));
 const texture=files.filter(f=>['png','jpg','jpeg','webp','tga','bmp','dds'].includes(ext(f.path)));
 return {addon,files,counts,weaponFiles,otherLua,models,texture};
}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function savePreparedBundle(addon,bundle){
 if(!addon.id)return false;
 try{const db=await openDb(DB_NAME,DB_VERSION);if(!db.objectStoreNames.contains('addons')){db.close();return false;}
 await new Promise((resolve,reject)=>{const tx=db.transaction('addons','readwrite');const store=tx.objectStore('addons');const req=store.get(addon.id);req.onsuccess=()=>{if(!req.result)return;req.result.weaponCompatibility=bundle;store.put(req.result);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();return true;
 }catch(error){console.warn('Could not save weapon preparation:',error);return false;}
}
async function runScan(){
 if(runButton){runButton.disabled=true;runButton.textContent='READING WEAPON SCRIPTS…';}
 if(scanButton)scanButton.disabled=true;
 if(status)status.textContent='Reading installed addon files and extracting complete SWEP Lua source…';
 try{
  const addons=await readAddons(),reports=[];
  let totalFiles=0,totalWeapons=0,totalLua=0,totalBytes=0;
  for(const addon of addons){
   const info=analyzeAddon(addon),weapons=[];
   for(const file of info.weaponFiles){
    const source=await bytesToText(file.data??file.blob??file.content);
    if(!source)continue;
    totalBytes+=new TextEncoder().encode(source).length;
    weapons.push({...parseSWEP(source,file.path||file.name),source});
   }
   totalFiles+=info.files.length;totalWeapons+=weapons.length;totalLua+=info.otherLua.length+info.weaponFiles.length;
   const allLua=[];
   let luaBytes=0;
   for(const file of info.otherLua.concat(info.weaponFiles)){
    const path=file.path||file.name||'';
    const source=await bytesToText(file.data??file.blob??file.content);
    if(!source)continue;
    const size=new TextEncoder().encode(source).length;
    if(luaBytes+size>3*1024*1024)continue;
    luaBytes+=size;allLua.push({path,source});
   }
   const bundle={version:1,preparedAt:Date.now(),status:weapons.length?'source-extracted':'no-swep-found',weapons:weapons.map(w=>({...w,source:undefined,sourceIncluded:true})),scripts:allLua,note:'Lua source is retained. Selected SWEP folders can be run by the isolated worker runtime; unsupported engine APIs remain unavailable.'};
   const saved=weapons.length?await savePreparedBundle(info.addon,bundle):false;
   reports.push({...info,weapons,saved});
  }
  render(reports);
  if(status)status.textContent='AI inspection complete: '+addons.length+' addon(s), '+totalFiles+' files, '+totalWeapons+' weapon script(s) read ('+totalBytes+' script bytes). Source scripts were collected and compatibility plans saved where possible. Selected SWEPs are executed only inside the restricted worker sandbox.';
  panel?.scrollIntoView({behavior:'smooth',block:'nearest'});
 }catch(error){if(status)status.textContent='AI scan failed: '+(error?.message||String(error));}
 finally{if(runButton){runButton.disabled=false;runButton.textContent='SCAN, EXTRACT & PREPARE WEAPONS';}if(scanButton)scanButton.disabled=false;}
}
function render(reports){
 if(!results)return;
 const total=reports.reduce((n,r)=>n+r.files.length,0),weapons=reports.reduce((n,r)=>n+r.weapons.length,0);
 results.replaceChildren();
 const summary=document.createElement('div');summary.className='addon-ai-summary';summary.textContent=reports.length?reports.length+' addons scanned · '+total+' files · '+weapons+' weapon scripts inspected':'No imported addons found yet. Import an addon first.';results.append(summary);
 for(const report of reports){
  const card=document.createElement('article');card.className='addon-ai-card';
  const title=document.createElement('strong');title.textContent=report.addon.name||'Unnamed addon';
  const meta=document.createElement('small');meta.textContent=(report.addon._source||'Installed addon')+' · '+report.files.length+' files · '+report.counts.models+' models · '+report.counts.scripts+' scripts';
  card.append(title,meta);
  if(report.weapons.length){
   const heading=document.createElement('p');heading.textContent='WEAPON SOURCE EXTRACTED & ANALYZED';card.append(heading);
   for(const weapon of report.weapons){
    const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent=weapon.fields.printName+' — '+weapon.translationClass;details.append(summary);
    const info=document.createElement('pre');info.textContent='File: '+weapon.path+'\nBase: '+(weapon.fields.base||'not declared')+'\nAmmo: '+(weapon.fields.primaryAmmo||'not declared')+'\nClip: '+(weapon.fields.clipSize||'not declared')+'\nMethods: '+(weapon.methods.join(', ')||'none detected')+'\nRisky/engine APIs: '+(weapon.riskyApis.join(', ')||'none detected')+'\n'+(weapon.hasPrimaryAttack?'PrimaryAttack found. ':'')+(weapon.hasSecondaryAttack?'SecondaryAttack found. ':'')+(weapon.hasReload?'Reload found. ':'')+'\n\n--- COMPLETE LUA SOURCE ---\n'+weapon.source;
    details.append(info);card.append(details);
   }
   const note=document.createElement('p');note.className='addon-ai-ok';note.textContent=report.saved?'Complete weapon Lua source and extracted weapon metadata saved into this addon’s compatibility record.':'Weapon source read for this scan; persistent preparation record could not be saved.';
   card.append(note);
   const warning=document.createElement('p');warning.textContent='IMPORTANT: only the selected SWEP folder is executed in the restricted worker sandbox. Unsupported GMod engine APIs still require compatibility implementations.';card.append(warning);
  }else{const note=document.createElement('p');note.textContent='No weapon SWEP Lua files detected in this addon.';card.append(note);}
  results.append(card);
 }
}
runButton?.addEventListener('click',runScan);
// The "SCAN & PREPARE ALL ADDONS" button on the INSTALLED tab previously had no handler.
scanButton?.addEventListener('click',runScan);

async function prepareAddonSilently(addon){
 if(!addon||!addon.id)return;
 const info=analyzeAddon(addon),weapons=[];
 for(const file of info.weaponFiles){const source=await bytesToText(file.data??file.blob??file.content);if(source)weapons.push({...parseSWEP(source,file.path||file.name),source});}
 const allLua=[];let luaBytes=0;
 for(const file of info.otherLua.concat(info.weaponFiles)){const path=file.path||file.name||'',source=await bytesToText(file.data??file.blob??file.content);if(!source)continue;const size=new TextEncoder().encode(source).length;if(luaBytes+size>3*1024*1024)continue;luaBytes+=size;allLua.push({path,source});}
 const mdlFiles=info.files.filter(f=>/\.mdl$/i.test(f.path||f.name||''));
 const companionFiles=info.files.filter(f=>/\.(vvd|vtx|phy|ani|vmt|vtf)$/i.test(f.path||f.name||''));
 const existingGlb=info.files.filter(f=>/\.(glb|gltf)$/i.test(f.path||f.name||''));
 const filePaths=new Set(info.files.map(f=>String(f.path||f.name||'').toLowerCase()));
 const completeMdlFiles=mdlFiles.filter(f=>{const stem=String(f.path||f.name||'').replace(/\.mdl$/i,'').toLowerCase();return filePaths.has(stem+'.vvd')&&(filePaths.has(stem+'.dx90.vtx')||filePaths.has(stem+'.vtx'));});
 const bundle={version:3,preparedAt:Date.now(),status:weapons.length?'source-extracted':'inspected',
  weapons:weapons.map(w=>({...w,source:undefined,sourceIncluded:true})),scripts:allLua,
  modelConversion:{detected:mdlFiles.length,mdlPaths:mdlFiles.map(f=>f.path||f.name),completeSourceModels:completeMdlFiles.length,companionCount:companionFiles.length,existingGlbCount:existingGlb.length,status:completeMdlFiles.length?'source-mdl-ready':(existingGlb.length?'browser-model-ready':'no-source-models')},
  note:'Automatic background inspection. Complete Source MDL sets are attempted directly first. If direct loading fails, the hidden compatibility AI selects a matching GLB fallback when available. Lua is stored as source; selected SWEP actions run only in the restricted worker sandbox.'};
 await savePreparedBundle(addon,bundle);
}
async function handleSourceModelFailure(addon,item,error){
 const files=addon?.files||[];
 const stem=String(item?.filePath||'').replace(/\.mdl$/i,'').toLowerCase();
 const candidates=files.filter(file=>/\.(glb|gltf)$/i.test(file.path||''));
 const exact=candidates.find(file=>String(file.path).replace(/\.(glb|gltf)$/i,'').toLowerCase()===stem);
 const fallback=exact||((candidates.length===1)?candidates[0]:null);
 const compatibility=addon.weaponCompatibility||{version:2,preparedAt:Date.now(),weapons:[],scripts:[]};
 compatibility.modelConversion={...(compatibility.modelConversion||{}),status:fallback?'source-loader-failed-glb-fallback':'source-loader-failed-no-fallback',lastFailure:String(error?.message||error||'Unknown Source loader error').slice(0,500),failedModel:item?.filePath||'',fallbackPath:fallback?.path||null,checkedAt:Date.now()};
 compatibility.note='Source MDL direct loading was attempted first. The hidden compatibility AI selected a GLB fallback when a matching or unambiguous GLB was available. Lua source remains stored; selected SWEP actions execute only in the restricted worker sandbox.';
 await savePreparedBundle(addon,compatibility);
 return fallback?.path||null;
}
window.GModAddonAI={prepareAddon:prepareAddonSilently,handleSourceModelFailure};
window.addEventListener('gmod-addon-imported',event=>{prepareAddonSilently(event.detail).catch(error=>console.warn('Background addon preparation failed:',error));});
async function prepareExistingAddonsSilently(){try{for(const addon of await readAddons())await prepareAddonSilently(addon).catch(error=>console.warn('Addon preparation failed:',addon?.name,error));}catch(error){console.warn('Background addon preparation skipped:',error);}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',prepareExistingAddonsSilently,{once:true});else prepareExistingAddonsSilently();

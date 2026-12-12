// GMod Addon AI: local compatibility scanner and safe repair planner.
// It scans both legacy GMA storage and the newer addon-library storage.
// It never executes imported scripts or downloads untrusted files.
const panel=document.getElementById('addon-ai-report');
const runButton=document.getElementById('addon-ai-run');
const status=document.getElementById('addon-ai-status');
const results=document.getElementById('addon-ai-results');

const DB_SOURCES=[
  {name:'GMA importer',db:'gmod-mini-addons',store:'addons',files:a=>(a.entries||[]).map(f=>({path:f.path,size:f.size||f.blob?.size||0}))},
  {name:'Addon browser',db:'gmod-mini-addon-library',store:'addons',files:a=>(a.files||[]).map(f=>({path:f.path,size:f.size||f.data?.byteLength||0}))}
];
const ext=path=>(String(path||'').split('.').pop()||'').toLowerCase();
const base=path=>(String(path||'').split('/').pop()||'').replace(/\.[^.]+$/,'').toLowerCase();
const dir=path=>String(path||'').includes('/')?String(path).slice(0,String(path).lastIndexOf('/')+1).toLowerCase():'';
function openDb(name){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(name);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function readSource(source){
  let db;
  try{
    db=await openDb(source.db);
    if(!db.objectStoreNames.contains(source.store))return [];
    return await new Promise((resolve,reject)=>{
      const req=db.transaction(source.store,'readonly').objectStore(source.store).getAll();
      req.onsuccess=()=>resolve((req.result||[]).map(addon=>({
        name:addon.name||'Unnamed addon',source:source.name,files:source.files(addon)
      })));
      req.onerror=()=>reject(req.error);
    });
  }catch(error){
    if(error?.name==='NotFoundError')return [];
    throw error;
  }finally{db?.close();}
}
function classify(files){
  const counts={models:0,textures:0,materials:0,sounds:0,scripts:0,maps:0,animations:0,other:0};
  for(const file of files){
    const e=ext(file.path);
    if(['glb','gltf','obj','fbx','stl','mdl','vvd','vtx','phy'].includes(e))counts.models++;
    else if(['png','jpg','jpeg','webp','tga','bmp','dds'].includes(e))counts.textures++;
    else if(['vmt','vtf','mat'].includes(e))counts.materials++;
    else if(['wav','mp3','ogg','flac'].includes(e))counts.sounds++;
    else if(['lua','js','ts','nut'].includes(e))counts.scripts++;
    else if(['bsp','nav','ain'].includes(e))counts.maps++;
    else if(['smd','dmx','anim'].includes(e))counts.animations++;
    else counts.other++;
  }
  return counts;
}
function analyzeAddon(addon){
  const files=addon.files||[],counts=classify(files),paths=files.map(f=>f.path);
  const modelFiles=files.filter(f=>['glb','gltf','obj','fbx','stl','mdl'].includes(ext(f.path)));
  const luaFiles=files.filter(f=>['lua','nut'].includes(ext(f.path)));
  const sourceMaterials=files.filter(f=>['vmt','vtf'].includes(ext(f.path)));
  const textureFiles=files.filter(f=>['png','jpg','jpeg','webp','tga','bmp','dds'].includes(ext(f.path)));
  const modelReports=modelFiles.map(model=>{
    const stem=base(model.path),folder=dir(model.path);
    const related=files.filter(f=>f.path!==model.path&&(
      (dir(f.path)===folder&&base(f.path)===stem)||
      (['png','jpg','jpeg','webp','tga','bmp','dds','vmt','vtf'].includes(ext(f.path))&&
       base(f.path).startsWith(stem))
    ));
    const hasTexture=related.some(f=>['png','jpg','jpeg','webp','tga','bmp','dds'].includes(ext(f.path)));
    const hasSourceMaterial=related.some(f=>['vmt','vtf'].includes(ext(f.path)));
    return {path:model.path,related:related.map(f=>f.path),hasTexture,hasSourceMaterial,format:ext(model.path)};
  });
  const issues=[];
  if(modelFiles.some(f=>['mdl','vvd','vtx'].includes(ext(f.path))))issues.push('Source Engine model files need conversion; they are not directly loadable by the browser.');
  if(sourceMaterials.length)issues.push('VMT/VTF materials need conversion to browser textures and material settings.');
  if(luaFiles.length)issues.push('Lua/Nut scripts were detected but are not executed. Their behavior needs a safe JavaScript port.');
  if(modelReports.some(m=>!m.hasTexture&&!m.hasSourceMaterial))issues.push('Some models have no matching local texture/material companions; a neutral fallback may be used.');
  if(modelReports.some(m=>m.format==='glb'||m.format==='gltf'))issues.push('GLB/GLTF models can be loaded by the game; included animation clips can be played, but missing rigging cannot be invented.');
  if(counts.maps)issues.push('Map files were found; BSP maps need conversion before they can load in this Three.js game.');
  return {name:addon.name,source:addon.source,fileCount:files.length,counts,modelReports,issues};
}
function escapeHtml(value){
  return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function render(reports){
  if(!results)return;
  const total=reports.reduce((n,r)=>n+r.fileCount,0);
  const totals=reports.reduce((a,r)=>{for(const k in r.counts)a[k]=(a[k]||0)+r.counts[k];return a;},{});
  const summary=reports.length
    ?'<div class="addon-ai-summary"><strong>'+reports.length+' addons scanned</strong><span>'+total+' files inspected</span><span>'+totals.models+' models · '+totals.textures+' textures · '+totals.scripts+' scripts · '+totals.maps+' maps</span></div>'
    :'<p>No imported addons found yet. Import a GMA or GitHub addon first.</p>';
  const cards=reports.map(report=>'<article class="addon-ai-card"><strong>'+escapeHtml(report.name)+'</strong><small>'+escapeHtml(report.source)+' · '+report.fileCount+' files</small><p>'+report.counts.models+' models · '+report.counts.textures+' images · '+report.counts.materials+' Source materials · '+report.counts.sounds+' sounds · '+report.counts.scripts+' scripts · '+report.counts.maps+' maps</p>'+
    (report.modelReports.length?'<details><summary>Model compatibility ('+report.modelReports.length+')</summary>'+report.modelReports.map(model=>'<div class="addon-ai-model"><b>'+escapeHtml(model.path)+'</b><small>'+(model.hasTexture?'Matching image found':'No matching image')+' · '+(model.hasSourceMaterial?'Source material found':'No Source material')+'</small>'+(model.related.length?'<small>Related: '+escapeHtml(model.related.join(', '))+'</small>':'')+'</div>').join('')+'</details>':'')+
    (report.issues.length?'<ul>'+report.issues.map(issue=>'<li>'+escapeHtml(issue)+'</li>').join('')+'</ul>':'<p class="addon-ai-ok">No obvious compatibility blockers found by the local scanner.</p>')+'</article>').join('');
  results.innerHTML=summary+cards;
}
async function runScan(){
  if(runButton){runButton.disabled=true;runButton.textContent='SCANNING ADDONS…';}
  if(status)status.textContent='Inspecting installed addon files on this device…';
  try{
    const addons=(await Promise.all(DB_SOURCES.map(readSource))).flat();
    const reports=addons.map(analyzeAddon);
    render(reports);
    const files=reports.reduce((n,r)=>n+r.fileCount,0);
    if(status)status.textContent='Scan complete: '+reports.length+' addon(s), '+files+' file(s). No imported scripts were executed and no files were changed.';
    panel?.scrollIntoView({behavior:'smooth',block:'nearest'});
  }catch(error){
    if(status)status.textContent='AI scan failed: '+(error?.message||String(error));
  }finally{
    if(runButton){runButton.disabled=false;runButton.textContent='RUN ADDON AI AUTOFIX';}
  }
}
runButton?.addEventListener('click',runScan);

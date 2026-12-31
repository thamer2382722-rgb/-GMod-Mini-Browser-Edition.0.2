// Browser-side GMA archive importer and local addon library.
import { mountAddon, unmountAddon, isAddonMounted } from './addon-vfs.js';
import { installAddon, deleteAddon } from './addon-library.js';
import { describeAddon } from './addon-report.js';
import { manifestOf, detectType } from './addon-assets.js';
import { openVPK, pickNeeded } from './vpk.js';
import { parseBSP } from './bsp.js';
const panel=document.getElementById('addons-panel');
const openButton=document.getElementById('addons-open');
const closeButton=document.getElementById('addons-close');
const importButton=document.getElementById('gma-import');
const fileInput=document.getElementById('gma-file');
const statusBox=document.getElementById('gma-status');
const list=document.getElementById('addons-list');
const count=document.getElementById('addons-count');
const browsePage=document.getElementById('addons-browse');
const installedPage=document.getElementById('addons-installed');
const tabs=[...document.querySelectorAll('.addon-tab')];
const workshopInput=document.getElementById('workshop-search-input');
const workshopSearchButton=document.getElementById('workshop-search-button');
const workshopHomeButton=document.getElementById('workshop-home-button');
const workshopStatus=document.getElementById('workshop-search-status');
const WORKSHOP_URL='https://steamcommunity.com/workshop/browse/?appid=4000';


const WORKER_API='https://gmod-workshop-api.thamer2382722.workers.dev';
const workshopResults=document.getElementById('workshop-results');
const githubSourceButton=document.getElementById('addon-source-github');
const githubCategory=document.getElementById('github-file-category');
const steamSourceButton=document.getElementById('addon-source-steam');
let addonSource='steam';
let workshopLoaded=false;

const GITHUB_EXTENSIONS={
  gma:'addons',zip:'addons','7z':'addons',rar:'addons','tar':'addons',gz:'addons','tgz':'addons',vpk:'addons',
  bsp:'maps',nav:'maps',ain:'maps',
  mdl:'models',phy:'models',vtx:'models',vvd:'models',ani:'models',glb:'models',gltf:'models',obj:'models',fbx:'models',stl:'models',
  lua:'scripts',json:'scripts',txt:'scripts',cfg:'scripts',ini:'scripts',xml:'scripts',vdf:'scripts',nut:'scripts',js:'scripts',ts:'scripts',kv:'scripts',res:'scripts',dat:'scripts',manifest:'scripts',html:'scripts',htm:'scripts',css:'scripts',
  vmt:'materials',vtf:'materials',wad:'materials',pcf:'materials',png:'images',jpg:'images',jpeg:'images',webp:'images',tga:'images',bmp:'images',dds:'images',gif:'images',
  wav:'audio',mp3:'audio',ogg:'audio',flac:'audio',mp4:'audio',webm:'audio'
};
const GITHUB_CATEGORY_LABELS={
  all:'supported files',maps:'map files and converted maps',addons:'addon archives',
  models:'model files and model packages',scripts:'script and configuration files',
  materials:'materials and textures',images:'images and textures',audio:'audio files'
};
function githubExtension(name){
  const match=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?match[1]:'';
}
function githubSearchMatches(value,query){
  const terms=String(query||'').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const haystack=String(value||'').toLowerCase();
  return !terms.length||terms.every(term=>haystack.includes(term));
}
function githubFileMatches(name){
  const path=String(name||'').toLowerCase(),ext=githubExtension(path),group=GITHUB_EXTENSIONS[ext];
  const category=githubCategory?.value||'all';
  if(category==='all')return !!ext;
  if(category==='maps'){
    return group==='maps'||(['glb','gltf','obj'].includes(ext)&&/(^|\/)maps?\//.test(path));
  }
  if(category==='models'){
    return group==='models'||(['glb','gltf','obj','fbx','stl'].includes(ext)&&/(^|\/)models?\//.test(path));
  }
  if(category==='materials')return group==='materials'||(['png','jpg','jpeg','webp','tga','bmp','dds'].includes(ext)&&/(^|\/)(materials?|textures?)\//.test(path));
  return group===category;
}
function setAddonSource(source){
  addonSource=source;
  const github=source==='github';
  githubSourceButton?.classList.toggle('active',github);
  steamSourceButton?.classList.toggle('active',!github);
  const heading=document.querySelector('.workshop-heading strong');
  const subheading=document.querySelector('.workshop-heading span');
  if(heading)heading.textContent=github?'GITHUB FILE BROWSER':'STEAM WORKSHOP';
  if(subheading)subheading.textContent=github?'PUBLIC REPOSITORIES · MAPS · ADDONS':'GARRY\'S MOD · APP 4000';
  if(workshopInput)workshopInput.placeholder=github?'Search maps, weapons, models, scripts…':'Search maps, weapons, props…';
  if(workshopSearchButton)workshopSearchButton.textContent=github?'SEARCH GITHUB':'SEARCH';
  if(workshopHomeButton)workshopHomeButton.hidden=github;
  if(githubCategory)githubCategory.hidden=!github;
  if(github)setWorkshopStatus('Searches public GMod repositories and scans supported files, including converted maps and grouped model assets.');
  else setWorkshopStatus('Search Steam Workshop for downloadable GMA archives.');
  if(workshopResults)workshopResults.replaceChildren();
}
githubSourceButton?.addEventListener('click',()=>setAddonSource('github'));
steamSourceButton?.addEventListener('click',()=>setAddonSource('steam'));
githubCategory?.addEventListener('change',()=>{if(addonSource==='github')searchGitHubFiles();});

const MODEL_ASSET_EXTENSIONS=new Set(['mdl','vvd','vtx','phy','ani','vmt','vtf','glb','gltf','obj','fbx','stl']);
function modelStem(path){return path.split('/').pop().replace(/\.(mdl|vvd|vtx|phy|ani|glb|gltf|obj|fbx|stl)$/i,'');}
const MAP_COMPANION_EXTENSIONS=new Set(['bsp','nav','ain','txt','json','lua','jpg','jpeg','png','webp','vmt','vtf','tga','dds','glb','gltf','obj']);
function githubAssetRoot(path,folder){
  const lower=String(path).toLowerCase(),match=lower.match(new RegExp('(?:^|/)'+folder+'/'));
  return match?lower.slice(0,match.index+(match[0].charAt(0)==='/'?1:0)):null;
}
function makeAssetPackage(repo,title,primary,assets,branch,assetType){
  const ref=branch||'main',unique=[...new Map(assets.map(file=>[file.path,file])).values()];
  return {
    title,modelName:primary.path.replace(/^.*?\/(?:models|maps)\//i,'').replace(/\.[^.]+$/,''),
    repository:repo,name:primary.path,
    size:unique.reduce((sum,file)=>sum+(file.size||0),0),
    assets:unique.map(file=>({path:file.path,size:file.size||0})),
    branch:ref,url:'https://raw.githubusercontent.com/'+repo+'/'+ref+'/'+primary.path.split('/').map(encodeURIComponent).join('/'),
    page:'https://github.com/'+repo+'/blob/'+ref+'/'+primary.path.split('/').map(encodeURIComponent).join('/'),
    kind:'asset-package',assetType
  };
}
function groupRepositoryMaps(repo,tree,branch){
  const files=tree.filter(file=>file.type==='blob'&&typeof file.path==='string');
  const primaries=files.filter(file=>/\.(bsp|glb|gltf|obj)$/i.test(file.path)&&(/(^|\/)maps?\//i.test(file.path)||/gm[_-]/i.test(file.path.split('/').pop())));
  return primaries.map(map=>{
    const stem=map.path.split('/').pop().replace(/\.(bsp|glb|gltf|obj)$/i,'');
    const dir=map.path.includes('/')?map.path.slice(0,map.path.lastIndexOf('/')+1):'';
    const assets=files.filter(file=>{
      const ext=githubExtension(file.path),base=file.path.split('/').pop();
      if(!MAP_COMPANION_EXTENSIONS.has(ext))return false;
      if(file.path===map.path)return true;
      return file.path.slice(0,file.path.lastIndexOf('/')+1).toLowerCase()===dir.toLowerCase()&&base.toLowerCase().replace(/\.[^.]+$/,'')===stem.toLowerCase();
    });
    return makeAssetPackage(repo,stem,map,assets,branch,'map');
  });
}
function groupRepositoryModels(repo,tree,branch){
  const files=tree.filter(file=>file.type==='blob'&&typeof file.path==='string');
  const primaries=files.filter(file=>/\.(mdl|glb|gltf|obj|fbx|stl)$/i.test(file.path)&&(/(^|\/)models?\//i.test(file.path)||!/(^|\/)maps?\//i.test(file.path)));
  return primaries.map(model=>{
    const stem=modelStem(model.path),dir=model.path.includes('/')?model.path.slice(0,model.path.lastIndexOf('/')+1):'';
    const modelRoot=githubAssetRoot(model.path,'models');
    const assets=files.filter(file=>{
      const path=file.path,base=path.split('/').pop(),ext=githubExtension(path);
      if(!MODEL_ASSET_EXTENSIONS.has(ext))return false;
      if(path===model.path)return true;
      const sameDir=path.slice(0,path.lastIndexOf('/')+1).toLowerCase()===dir.toLowerCase();
      const matchingStem=base.toLowerCase().startsWith(stem.toLowerCase()+'.');
      const materialMatch=/(^|\/)materials?\//i.test(path)&&
        (modelRoot===null||githubAssetRoot(path,'materials')===modelRoot)&&
        base.toLowerCase().replace(/\.(vmt|vtf|png|jpe?g|webp|tga|dds)$/,'').startsWith(stem.toLowerCase());
      return (sameDir&&matchingStem)||materialMatch;
    });
    return makeAssetPackage(repo,stem,model,assets,branch,'model');
  });
}
function crc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++){crc^=bytes[i];for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
  return (crc^0xffffffff)>>>0;
}
function makeStoredZip(entries){
  const encoder=new TextEncoder(),locals=[],centrals=[];let offset=0;
  for(const entry of entries){
    const name=encoder.encode(entry.path),data=entry.data,crc=crc32(data);
    const local=new Uint8Array(30+name.length+data.length),lv=new DataView(local.buffer);
    lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);
    lv.setUint16(8,0,true);lv.setUint32(14,crc,true);lv.setUint32(18,data.length,true);lv.setUint32(22,data.length,true);
    lv.setUint16(26,name.length,true);local.set(name,30);local.set(data,30+name.length);locals.push(local);
    const central=new Uint8Array(46+name.length),cv=new DataView(central.buffer);
    cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);
    cv.setUint16(10,0,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);
    cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);central.set(name,46);centrals.push(central);
    offset+=local.length;
  }
  const centralSize=centrals.reduce((sum,item)=>sum+item.length,0);
  const end=new Uint8Array(22),ev=new DataView(end.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(8,entries.length,true);ev.setUint16(10,entries.length,true);
  ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
  return new Blob([...locals,...centrals,end],{type:'application/zip'});
}
async function downloadGitHubModelPackage(item,button){
  const old=button.textContent;button.disabled=true;button.textContent='BUILDING…';
  try{
    if(!Array.isArray(item.assets)||!item.assets.length)throw new Error('No related model assets were found.');
    if(item.assets.length>1000)throw new Error('This model package has too many files.');
    const total=item.assets.reduce((sum,file)=>sum+file.size,0);
    if(total>200*1024*1024)throw new Error('Model package exceeds the 200 MB safety limit.');
    setWorkshopStatus('Collecting '+item.assets.length+' files for '+item.modelName+'…');
    const entries=[];let received=0;
    for(const asset of item.assets){
      const url='https://raw.githubusercontent.com/'+item.repository+'/'+item.branch+'/'+asset.path.split('/').map(encodeURIComponent).join('/');
      const response=await fetch(url,{cache:'no-store'});
      if(!response.ok)throw new Error('Could not download '+asset.path+' (HTTP '+response.status+').');
      const data=new Uint8Array(await response.arrayBuffer());
      received+=data.length;if(received>200*1024*1024)throw new Error('Downloaded model package exceeds 200 MB.');
      entries.push({path:asset.path,data});
      button.textContent=''+entries.length+'/'+item.assets.length;
    }
    const zip=makeStoredZip(entries),url=URL.createObjectURL(zip),a=document.createElement('a');
    const safeName=(item.modelName.split('/').pop()||item.title||'gmod-addon').replace(/[^a-z0-9._-]/gi,'_');
    a.href=url;a.download=safeName+'.zip';document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    setWorkshopStatus('Created complete '+(item.assetType||'addon')+' package '+safeName+'.zip with '+entries.length+' files, including '+(item.luaCount||0)+' Lua and '+(item.weaponScripts||0)+' SWEP scripts, preserving repository paths.');
  }catch(error){setWorkshopStatus('MODEL PACKAGE ERROR: '+(error?.message||String(error)));}
  finally{button.disabled=false;button.textContent=old;}
}

function buildRepositoryAddonBundle(repo,tree,branch,category,query){
  const files=tree.filter(file=>file.type==='blob'&&typeof file.path==='string');
  const detected=files.filter(file=>{
    const path=file.path,ext=githubExtension(path);
    if(category==='maps')return /\.(bsp|glb|gltf|obj)$/i.test(path)&&(/(^|\/)maps?\//i.test(path)||/gm[_-]/i.test(path.split('/').pop()))&&githubSearchMatches(path,query);
    if(category==='models')return /\.(mdl|glb|gltf|obj|fbx|stl)$/i.test(path)&&!/(^|\/)maps?\//i.test(path)&&githubSearchMatches(path,query);
    if(category==='scripts')return /\.lua$/i.test(path)&&githubSearchMatches(path,query);
    if(category==='addons')return /\.(gma|zip|7z|rar|vpk)$/i.test(path)&&githubSearchMatches(path,query);
    return githubFileMatches(path)&&githubSearchMatches(path,query);
  });
  if(!detected.length)return null;
  const hasMap=detected.some(f=>/\.(bsp|glb|gltf|obj)$/i.test(f.path)&&(/(^|\/)maps?\//i.test(f.path)||/gm[_-]/i.test(f.path.split('/').pop())));
  const hasModel=detected.some(f=>/\.(mdl|glb|gltf|obj|fbx|stl)$/i.test(f.path)&&!/(^|\/)maps?\//i.test(f.path));
  const hasWeapon=files.some(f=>/\.lua$/i.test(f.path)&&/(^|\/)lua\/weapons\//i.test(f.path));
  const relevant=files.filter(file=>{
    const path=file.path,ext=githubExtension(path);
    const lua=/\.lua$/i.test(path);
    const supported=!!GITHUB_EXTENSIONS[ext]||lua;
    if(!supported)return false;
    // Keep all Lua source in the same bundle, not just the matching SWEP file.
    if(lua)return true;
    if(detected.some(d=>d.path===path))return true;
    // Keep model/map companion assets and common addon metadata/configuration.
    if(['mdl','vvd','vtx','phy','ani','glb','gltf','obj','fbx','stl','vmt','vtf','png','jpg','jpeg','webp','tga','bmp','dds','wav','mp3','ogg','json','cfg','txt','vdf','nut','js','ts','kv','res','dat','manifest'].includes(ext))return true;
    return false;
  });
  const unique=[...new Map(relevant.map(file=>[file.path,file])).values()];
  if(!unique.length)return null;
  const size=unique.reduce((sum,file)=>sum+(Number(file.size)||0),0);
  const label=hasMap?'MAP':hasModel?'MODEL':hasWeapon?'WEAPON / ADDON':'ADDON';
  const title=(repo.name||repo.full_name)+' · COMPLETE '+label+' PACKAGE';
  const previewFile=unique.find(file=>/\.(png|jpe?g|webp|gif)$/i.test(file.path)&&/(preview|thumb|thumbnail|icon|banner|cover|workshop)/i.test(file.path))||unique.find(file=>/\.(png|jpe?g|webp)$/i.test(file.path));
  const previewUrl=previewFile?'https://raw.githubusercontent.com/'+repo.full_name+'/'+(branch||'main').split('/').map(encodeURIComponent).join('/')+'/'+previewFile.path.split('/').map(encodeURIComponent).join('/'):((repo.owner&&repo.owner.avatar_url)||'');
  return {
    title,modelName:repo.name||repo.full_name,repository:repo.full_name,name:unique[0].path,
    size,assets:unique.map(file=>({path:file.path,size:Number(file.size)||0})),
    branch:branch||'main',page:repo.html_url,kind:'asset-package',assetType:hasMap?'map':hasModel?'model':'addon',
    bundleType:'complete-repository-addon',ownerId:repo.owner?.id||null,ownerLogin:repo.owner?.login||repo.owner?.name||repo.full_name.split('/')[0],ownerAvatarUrl:repo.owner?.avatar_url||'',previewUrl,description:repo.description||'',stars:repo.stargazers_count||0,updatedAt:repo.updated_at||'',luaCount:unique.filter(f=>/\.lua$/i.test(f.path)).length,
    weaponScripts:unique.filter(f=>/\.lua$/i.test(f.path)&&/(^|\/)lua\/weapons\//i.test(f.path)).length
  };
}
async function searchGitHubFiles(){
  const query=workshopInput?.value.trim().slice(0,80)||'';
  if(workshopSearchButton)workshopSearchButton.disabled=true;
  const cacheKey='gmod-github-workshop-v2:'+((githubCategory?.value||'all')+':'+query.toLowerCase());
  try{
    const cached=JSON.parse(localStorage.getItem(cacheKey)||'null');
    if(cached&&Date.now()-cached.savedAt<6*60*60*1000&&Array.isArray(cached.results)){
      renderGitHubResults(cached.results);
      const luaTotal=cached.results.reduce((sum,item)=>sum+(item.luaCount||0),0);
      const swepTotal=cached.results.reduce((sum,item)=>sum+(item.weaponScripts||0),0);
      setWorkshopStatus('Loaded '+cached.results.length+' cached complete package(s) · '+luaTotal+' Lua · '+swepTotal+' SWEP. Cached results avoid extra GitHub API requests.');
      if(workshopSearchButton)workshopSearchButton.disabled=false;
      return;
    }
  }catch{}
  setWorkshopStatus('Checking GitHub API limits and searching…');
  if(workshopResults)workshopResults.replaceChildren();
  try{
    const category=githubCategory?.value||'all';
    const repoTerms={maps:'garrysmod map',models:'garrysmod models',addons:'garrysmod addon',scripts:'garrysmod lua weapon swep',materials:'garrysmod materials',images:'garrysmod textures',audio:'garrysmod sounds',all:'garrysmod OR gmod'};
    const repoQuery=[repoTerms[category]||repoTerms.all,query].filter(Boolean).join(' ');
    const response=await fetch('https://api.github.com/search/repositories?q='+encodeURIComponent(repoQuery)+'&per_page=10&sort=stars',{headers:{Accept:'application/vnd.github+json'},cache:'no-store'});
    if(response.status===403||response.status===429){
      const remaining=response.headers.get('X-RateLimit-Remaining');
      const reset=response.headers.get('X-RateLimit-Reset');
      const resetText=reset?new Date(Number(reset)*1000).toLocaleTimeString(): 'later';
      throw new Error('GitHub API rate limit reached (remaining: '+(remaining??'0')+'). Try again after '+resetText+'. Previously cached searches can still load.');
    }
    if(!response.ok)throw new Error('GitHub repository search returned HTTP '+response.status+'.');
    const data=await response.json(),repos=Array.isArray(data.items)?data.items:[];
    if(!repos.length){renderGitHubResults([]);setWorkshopStatus('No matching public repositories. Try a broader search.');return;}
    setWorkshopStatus('Scanning complete repository trees. Every matching package will include its Lua and SWEP files…');
    const bundles=await Promise.all(repos.slice(0,10).map(async repo=>{
      const branch=repo.default_branch||'main';
      let treeData=null;
      const treeCacheKey='gmod-github-tree-v1:'+repo.full_name+':'+branch;
      try{const saved=JSON.parse(localStorage.getItem(treeCacheKey)||'null');if(saved&&Date.now()-saved.savedAt<12*60*60*1000)treeData=saved.data;}catch{}
      if(!treeData){
        const treeResponse=await fetch('https://api.github.com/repos/'+repo.full_name+'/git/trees/'+encodeURIComponent(branch)+'?recursive=1',{headers:{Accept:'application/vnd.github+json'},cache:'no-store'});
        if(treeResponse.status===403||treeResponse.status===429)return null;
        if(!treeResponse.ok)return null;
        treeData=await treeResponse.json();
        try{localStorage.setItem(treeCacheKey,JSON.stringify({savedAt:Date.now(),data:treeData}));}catch{}
      }
      if(!Array.isArray(treeData.tree))return null;
      return buildRepositoryAddonBundle(repo,treeData.tree,branch,category,query);
    }));
    const results=bundles.filter(Boolean).slice(0,30);
    renderGitHubResults(results);
    try{localStorage.setItem(cacheKey,JSON.stringify({savedAt:Date.now(),results}));}catch{}
    const luaTotal=results.reduce((sum,item)=>sum+(item.luaCount||0),0);
    const swepTotal=results.reduce((sum,item)=>sum+(item.weaponScripts||0),0);
    setWorkshopStatus(results.length?
      'Found '+results.length+' complete repository package(s). Combined contents include '+luaTotal+' Lua file(s), including '+swepTotal+' SWEP file(s), plus detected model/map/addon assets. No individual script results are shown.':
      'No matching complete repositories found. Try another search or category.');
  }catch(error){setWorkshopStatus('GitHub search failed: '+(error?.message||String(error)));}
  finally{if(workshopSearchButton)workshopSearchButton.disabled=false;}
}

async function importGitHubItem(item,button){
  const original=button.textContent;
  button.disabled=true;
  button.textContent='IMPORTING…';
  try{
    const isPackage=item.kind==='asset-package';
    const assets=isPackage?item.assets:[{path:item.name,size:item.size||0,url:item.url}];
    if(!Array.isArray(assets)||!assets.length)throw new Error('No files are available to import.');
    if(assets.length>1000)throw new Error('This package contains too many files (maximum 1,000).');
    const declared=assets.reduce((sum,file)=>sum+(Number(file.size)||0),0);
    if(declared>250*1024*1024)throw new Error('Import exceeds the 250 MB safety limit.');
    setWorkshopStatus('Importing '+(item.title||item.name)+' ('+assets.length+' file'+(assets.length===1?'':'s')+')…');
    const importedFiles=[];
    let total=0;
    for(let i=0;i<assets.length;i++){
      const asset=assets[i];
      const url=asset.url||('https://raw.githubusercontent.com/'+item.repository+'/'+(item.branch||'main')+'/'+asset.path.split('/').map(encodeURIComponent).join('/'));
      const response=await fetch(url,{cache:'no-store'});
      if(!response.ok)throw new Error('Could not fetch '+asset.path+' (HTTP '+response.status+').');
      const data=await response.arrayBuffer();
      if(!data.byteLength)throw new Error('The file '+asset.path+' is empty.');
      total+=data.byteLength;
      if(total>250*1024*1024)throw new Error('Downloaded files exceed the 250 MB safety limit.');
      importedFiles.push({path:asset.path,size:data.byteLength,data});
      button.textContent=''+(i+1)+'/'+assets.length;
    }
    const baseName=(item.modelName||item.title||item.name||'Imported GitHub files').split('/').pop();
    const record={
      id:crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random(),
      name:baseName.replace(/\.[^.]+$/,'')||'Imported GitHub files',
      description:'Imported from public GitHub repository '+item.repository+'. Original file paths are preserved. Creator: '+(item.ownerLogin||item.repository.split('/')[0])+'; GitHub owner ID: '+(item.ownerId??'unknown')+'.',
      author:item.ownerLogin||item.repository,ownerId:item.ownerId||null,ownerAvatarUrl:item.ownerAvatarUrl||'',previewUrl:item.previewUrl||'',repository:item.repository,
      sourceName:'GitHub · '+item.repository,
      version:1,addonVersion:1,steamId:'0',required:[],
      total,fileCount:importedFiles.length,files:importedFiles,
      importedAt:Date.now(),enabled:false,
      sourceUrl:item.page||item.url||''
    };
    await installAddon(record);
    await refreshList();
    tabs.forEach(tab=>tab.classList.toggle('active',tab.dataset.tab==='installed'));
    browsePage.hidden=true;
    installedPage.hidden=false;
    setWorkshopStatus('IMPORTED: '+record.name+' · '+record.fileCount+' file(s) saved in INSTALLED. Files are stored, not executed.');
  }catch(error){
    setWorkshopStatus('IMPORT ERROR: '+(error?.message||String(error)));
  }finally{
    button.disabled=false;
    button.textContent=original;
  }
}
function renderGitHubResults(items){
  if(!workshopResults)return;
  workshopResults.replaceChildren();
  if(!items.length){
    const p=document.createElement('p');p.className='addons-empty';p.textContent='No matching supported files found.';workshopResults.append(p);return;
  }
  for(const item of items){
    const card=document.createElement('article');card.className='workshop-result github-gma-result';
    const image=document.createElement('img');image.className='workshop-preview github-workshop-preview';image.src=item.previewUrl||item.ownerAvatarUrl||'';image.alt=(item.title||'Workshop item')+' preview';image.loading='lazy';image.referrerPolicy='no-referrer';image.onerror=()=>{if(item.ownerAvatarUrl&&image.src!==item.ownerAvatarUrl)image.src=item.ownerAvatarUrl;else image.hidden=true;};if(image.src)card.append(image);
    const details=document.createElement('div');details.className='workshop-result-details';
    const title=document.createElement('strong');title.textContent=item.title||item.name;
    const group=GITHUB_EXTENSIONS[githubExtension(item.name)]||'file';
    const meta=document.createElement('small');
    meta.textContent=item.repository+' · COMPLETE '+String(item.assetType||group).toUpperCase()+' PACKAGE · '+item.assets.length+' files · '+(item.luaCount||0)+' Lua · '+(item.weaponScripts||0)+' SWEP'+(item.size?' · '+(item.size/1024/1024).toFixed(2)+' MB':'');
    details.append(title,meta);
    const description=document.createElement('small');description.className='github-workshop-description';description.textContent=item.description||'Community addon package from GitHub.';details.append(description);
    const owner=document.createElement('div');owner.className='github-workshop-owner';
    if(item.ownerAvatarUrl){const avatar=document.createElement('img');avatar.src=item.ownerAvatarUrl;avatar.alt='';avatar.loading='lazy';owner.append(avatar);}
    const ownerText=document.createElement('small');ownerText.textContent='CREATOR: '+(item.ownerLogin||item.repository.split('/')[0])+' · OWNER ID: '+(item.ownerId??'not provided')+' · ★ '+(item.stars||0);owner.append(ownerText);details.append(owner);
    const actions=document.createElement('div');actions.className='workshop-result-actions';
    const view=document.createElement('a');view.href=item.page;view.target='_blank';view.rel='noopener noreferrer';view.textContent='VIEW SOURCE';view.className='github-gma-link';
    if(item.kind==='asset-package'){
      const packageButton=document.createElement('button');packageButton.type='button';packageButton.className='github-gma-download';packageButton.textContent='BUILD COMPLETE '+(item.assetType==='map'?'MAP':item.assetType==='model'?'MODEL':'ADDON')+' ZIP ('+item.assets.length+' FILES)';
      packageButton.addEventListener('click',()=>downloadGitHubModelPackage(item,packageButton));
      const importPackage=document.createElement('button');importPackage.type='button';importPackage.className='github-gma-download';importPackage.textContent='IMPORT PACKAGE';
      importPackage.addEventListener('click',()=>importGitHubItem(item,importPackage));
      actions.append(view,packageButton,importPackage);
    }else{
      const download=document.createElement('a');download.href=item.url;download.target='_blank';download.rel='noopener noreferrer';download.textContent='OPEN / DOWNLOAD';download.className='github-gma-download';
      const importFile=document.createElement('button');importFile.type='button';importFile.className='github-gma-download';importFile.textContent='IMPORT FILE';
      importFile.addEventListener('click',()=>importGitHubItem(item,importFile));
      actions.append(view,download,importFile);
    }
    card.append(details,actions);workshopResults.append(card);
  }
}

function setWorkshopStatus(message){if(workshopStatus)workshopStatus.textContent=message;}
function renderWorkshopResults(items){
  if(!workshopResults)return;
  workshopResults.replaceChildren();
  if(!items.length){const p=document.createElement('p');p.className='addons-empty';p.textContent='No downloadable GMA files were found. Try another search.';workshopResults.append(p);return;}
  for(const item of items){
    const card=document.createElement('article');card.className='workshop-result';
    const preview=item.previewUrl||item.preview||item.image||'';
    if(preview){const image=document.createElement('img');image.className='workshop-preview';image.src=preview;image.alt='Preview for '+(item.title||'Workshop addon');image.loading='lazy';image.referrerPolicy='no-referrer';image.onerror=()=>{image.hidden=true;};card.append(image);}
    const details=document.createElement('div');details.className='workshop-result-details';
    const title=document.createElement('strong');title.textContent=item.title||('Workshop item '+item.id);
    const bytes=Number(item.fileSize??item.size??0);
    const meta=document.createElement('small');meta.textContent='ID: '+(item.id||'unknown')+(bytes?' · '+(bytes/1024/1024).toFixed(2)+' MB':'')+(item.type?' · '+String(item.type).toUpperCase():'')+(item.format?' · '+String(item.format).toUpperCase():'');
    details.append(title,meta);
    const author=item.author||item.creator||'';
    if(author){const by=document.createElement('small');by.textContent='By '+author;details.append(by);}
    const description=item.description||'';
    if(description){const desc=document.createElement('p');desc.className='workshop-description';desc.textContent=description;details.append(desc);}
    const tags=Array.isArray(item.tags)?item.tags.filter(Boolean):[];
    if(tags.length){const tagLine=document.createElement('small');tagLine.className='workshop-tags';tagLine.textContent=tags.join(' · ');details.append(tagLine);}
    const required=Array.isArray(item.required)?item.required.filter(Boolean):[];
    if(required.length){const req=document.createElement('small');req.textContent='Requires: '+required.join(', ');details.append(req);}
    const actions=document.createElement('div');actions.className='workshop-result-actions';
    const workshopUrl=item.workshopUrl||('https://steamcommunity.com/sharedfiles/filedetails/?id='+encodeURIComponent(item.id||''));
    const open=document.createElement('button');open.type='button';open.textContent='VIEW';open.addEventListener('click',()=>window.open(workshopUrl,'_blank','noopener'));
    actions.append(open);
    if(item.downloadAvailable&&item.downloadUrl){
      const download=document.createElement('button');download.type='button';download.className='workshop-download';download.textContent='DOWNLOAD';
      download.addEventListener('click',()=>downloadWorkshopItem(item,download));actions.append(download);
    }else{
      const unavailable=document.createElement('small');unavailable.className='workshop-no-download';unavailable.textContent='Direct file unavailable';actions.append(unavailable);
    }
    card.append(details,actions);workshopResults.append(card);
  }
}
async function searchWorkshop(){
  if(addonSource==='github')return searchGitHubFiles();
  const query=workshopInput?.value.trim().slice(0,100)||'';
  
  if(workshopSearchButton)workshopSearchButton.disabled=true;
  setWorkshopStatus(query?'Searching Steam Workshop…':'Loading popular Workshop addons…');
  if(workshopResults)workshopResults.replaceChildren();
  try{
    const response=await fetch(WORKER_API+'/search'+(query?'?q='+encodeURIComponent(query):''),{cache:'no-store'});
    let data;
    try{data=await response.json();}catch{throw new Error('The Workshop server returned an invalid response. Check the Cloudflare Worker deployment.');}
    if(!response.ok||!data.ok)throw new Error(data.error||'Workshop search failed (HTTP '+response.status+').');
    const gmaItems=(Array.isArray(data.items)?data.items:[]).filter(item=>item.downloadAvailable===true&&item.downloadUrl);
    renderWorkshopResults(gmaItems);
    workshopLoaded=true;
    const stats=data.stats||{};
    setWorkshopStatus(gmaItems.length?'Found '+gmaItems.length+' verified GMA addon(s)'+(query?' for “'+query+'”.':' (popular addons).')+' Non-GMA files are hidden.':'No verified GMA files in this batch. Checked '+(stats.checked??0)+' items; Steam exposed '+(stats.detailsFound??0)+' item details from '+(stats.idsFound??0)+' IDs. Try a different search.');
  }catch(error){setWorkshopStatus('Search failed: '+(error?.message||String(error)));}
  finally{if(workshopSearchButton)workshopSearchButton.disabled=false;}
}
async function downloadWorkshopItem(item,button){
  const original=button.textContent;button.disabled=true;button.textContent='DOWNLOADING…';
  setWorkshopStatus('Connecting to Steam to download '+(item.title||'this addon')+'…');
  try{
    const downloadUrl=item.downloadUrl||WORKER_API+'/download?id='+encodeURIComponent(item.id);
    const response=await fetch(downloadUrl,{method:'GET',cache:'no-store'});
    if(!response.ok){let message='Steam did not provide a downloadable file (HTTP '+response.status+').';try{const data=await response.json();message=data.error||message;}catch{}throw new Error(message);}
    const type=(response.headers.get('Content-Type')||'').toLowerCase();
    if(type.includes('text/html'))throw new Error('Steam returned a web page instead of a GMA file.');
    const length=Number(response.headers.get('Content-Length')||0);
    if(length>250*1024*1024)throw new Error('Addon exceeds the 250 MB safety limit.');
    if(navigator.storage?.estimate&&length){
      const estimate=await navigator.storage.estimate();
      if(estimate.quota&&estimate.usage+length>estimate.quota*0.85)throw new Error('Not enough browser storage space for this addon.');
    }
    setWorkshopStatus('Receiving addon file…');
    const buffer=await response.arrayBuffer();
    if(!buffer.byteLength)throw new Error('Steam returned an empty download.');
    if(buffer.byteLength>250*1024*1024)throw new Error('Addon exceeds the 250 MB safety limit.');
    setWorkshopStatus('Checking GMA archive…');
    const parsed=await readGMA(buffer);
    const record={id:crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random(),name:parsed.name||item.title,description:parsed.description||item.description||'',author:parsed.author||item.author||'',sourceName:'Steam Workshop · '+item.id,version:parsed.version,addonVersion:parsed.addonVersion,steamId:parsed.steamId,workshopId:String(item.id),base:!!parsed.base,required:parsed.required?.length?parsed.required:(Array.isArray(item.required)?item.required:[]),workshopMetadata:{id:String(item.id),title:item.title||parsed.name||'',author:item.author||'',description:item.description||'',tags:Array.isArray(item.tags)?item.tags:[],time:item.time||null,gma_crc:item.gma_crc??null,type:item.type||'',size:item.size??item.fileSize??parsed.total,required:Array.isArray(item.required)?item.required:[],preview:item.preview||item.previewUrl||'',format:item.format||'gma'},total:parsed.total,fileCount:parsed.files.length,files:parsed.files,importedAt:Date.now(),enabled:false};
    setWorkshopStatus('Saving '+record.name+' to your in-game addon library…');
    await installAddon(record);
    await refreshList();
    tabs.forEach(t=>t.classList.toggle('active',t.dataset.tab==='installed'));
    browsePage.hidden=true;installedPage.hidden=false;
    setWorkshopStatus('SUCCESS: '+record.name+' was downloaded and imported. It is now in INSTALLED.');
  }catch(error){setWorkshopStatus('DOWNLOAD ERROR: '+(error?.message||String(error)));}
  finally{button.disabled=false;button.textContent=original;}
}
function openWorkshopSearch(){searchWorkshop();}
workshopSearchButton?.addEventListener('click',openWorkshopSearch);
workshopInput?.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();openWorkshopSearch();}});
workshopHomeButton?.addEventListener('click',()=>{if(workshopInput)workshopInput.value='';searchWorkshop();});

const DB_NAME='gmod-mini-addon-library';
const DB_VERSION=3;
function showPanel(show){if(!panel)return;panel.classList.toggle('addons-hidden',!show);panel.setAttribute('aria-hidden',String(!show));}
function openAddonBrowser(){showPanel(true);if(!workshopLoaded)searchWorkshop();}
openButton?.addEventListener('click',openAddonBrowser);
// Bind the startup-menu button here too, so opening the browser does not depend on main.js.
document.getElementById('menu-addons')?.addEventListener('click',openAddonBrowser);
closeButton?.addEventListener('click',()=>showPanel(false));
panel?.addEventListener('click',e=>{if(e.target===panel)showPanel(false);});
tabs.forEach(tab=>tab.addEventListener('click',()=>{tabs.forEach(t=>t.classList.toggle('active',t===tab));const installed=tab.dataset.tab==='installed';browsePage.hidden=installed;installedPage.hidden=!installed;if(installed)refreshList();}));
importButton?.addEventListener('click',()=>fileInput?.click());
function openDB(){
  return new Promise((resolve,reject)=>{
    const openAtVersion=(version,repairing=false)=>{
      const req=version===null?indexedDB.open(DB_NAME):indexedDB.open(DB_NAME,version);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains('addons'))db.createObjectStore('addons',{keyPath:'id'});
      };
      req.onerror=()=>reject(req.error||new Error('Could not open addon database.'));
      req.onblocked=()=>reject(new Error('Addon database upgrade is blocked. Close other game tabs and reload.'));
      req.onsuccess=()=>{
        const db=req.result;
        db.onversionchange=()=>db.close();
        if(db.objectStoreNames.contains('addons')){resolve(db);return;}
        const nextVersion=db.version+1;
        db.close();
        if(repairing){reject(new Error('Addon database repair failed: the addons store is still missing.'));return;}
        openAtVersion(nextVersion,true);
      };
    };
    openAtVersion(null,false);
  });
}
function transact(mode,fn){return openDB().then(db=>new Promise((resolve,reject)=>{let tx;try{tx=db.transaction('addons',mode);const store=tx.objectStore('addons');const request=fn(store);tx.oncomplete=()=>{db.close();resolve(request?.result);};tx.onabort=()=>{db.close();reject(tx.error||new Error('Addon database transaction was aborted.'));};tx.onerror=()=>{db.close();reject(tx.error||new Error('Addon database transaction failed.'));};}catch(error){try{tx?.abort();}catch{}db.close();reject(error);}}));}
async function parseExtractedZip(buffer){
  const bytes=new Uint8Array(buffer),view=new DataView(buffer);
  const u16=(p)=>{if(p<0||p+2>bytes.length)throw new Error('ZIP archive is truncated.');return view.getUint16(p,true);};
  const u32=(p)=>{if(p<0||p+4>bytes.length)throw new Error('ZIP archive is truncated.');return view.getUint32(p,true);};
  // Locate the End of Central Directory record (including ZIP comments).
  let eocd=-1;
  for(let p=Math.max(0,bytes.length-65557);p<=bytes.length-22;p++){
    if(u32(p)===0x06054b50&&p+22+u16(p+20)<=bytes.length){eocd=p;break;}
  }
  if(eocd<0)throw new Error('This ZIP is not valid or uses an unsupported ZIP64 format.');
  if(u16(eocd+4)!==0||u16(eocd+6)!==0)throw new Error('Multi-disk ZIP archives are not supported.');
  const count=u16(eocd+10),centralSize=u32(eocd+12),centralOffset=u32(eocd+16);
  if(count===0xffff||centralSize===0xffffffff||centralOffset===0xffffffff)throw new Error('ZIP64 archives are not supported yet. Please export a standard ZIP from Gmad.');
  if(count>100000||centralOffset+centralSize>eocd)throw new Error('ZIP has an invalid file table.');
  const decoder=new TextDecoder(),files=[];let total=0,pos=centralOffset;
  for(let i=0;i<count;i++){
    if(u32(pos)!==0x02014b50)throw new Error('ZIP central directory is damaged.');
    const flags=u16(pos+8),method=u16(pos+10),crc=u32(pos+16),compressed=u32(pos+20),size=u32(pos+24);
    const nameLength=u16(pos+28),extraLength=u16(pos+30),commentLength=u16(pos+32),localOffset=u32(pos+42);
    const name=decoder.decode(bytes.subarray(pos+46,pos+46+nameLength)).replace(/\\/g,'/');
    pos+=46+nameLength+extraLength+commentLength;
    if(flags&1)throw new Error('Password-protected ZIP files are not supported.');
    if(!name||name.endsWith('/'))continue;
    if(name.startsWith('/')||name.split('/').some(part=>part==='..')||/^[a-zA-Z]:/.test(name))throw new Error('Unsafe path found in ZIP: '+name);
    if(files.length>=100000)throw new Error('ZIP contains too many files.');
    total+=size;if(total>250*1024*1024)throw new Error('Extracted ZIP exceeds the 250 MB safety limit.');
    if(u32(localOffset)!==0x04034b50)throw new Error('ZIP local file header is damaged.');
    const localNameLength=u16(localOffset+26),localExtraLength=u16(localOffset+28);
    const dataStart=localOffset+30+localNameLength+localExtraLength;
    if(dataStart+compressed>bytes.length)throw new Error('ZIP file data is truncated: '+name);
    const packed=bytes.slice(dataStart,dataStart+compressed);
    let data;
    if(method===0)data=packed;
    else if(method===8){
      if(typeof DecompressionStream==='undefined')throw new Error('This browser cannot decompress ZIP files. Use Gmad export as an uncompressed ZIP or import a .gma.');
      try{const stream=new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));data=new Uint8Array(await new Response(stream).arrayBuffer());}
      catch(error){throw new Error('Could not decompress '+name+': '+(error?.message||String(error)));}
    }else throw new Error('Unsupported ZIP compression method '+method+' in '+name+'.');
    if(data.byteLength!==size)throw new Error('Extracted size mismatch for '+name+'.');
    files.push({path:name,size:data.byteLength,data:data.buffer});
  }
  if(!files.length)throw new Error('This ZIP contains no files.');
  const archives=files.filter(file=>/\.gma$/i.test(file.path));
  if(archives.length)return {archives};
  const gmodFolders=new Set(['lua','models','materials','sound','weapons','gamemodes','maps']);
  const hasGmodFiles=files.some(file=>file.path.split('/').some((part,index,parts)=>gmodFolders.has(part.toLowerCase())&&index<parts.length-1));
  if(!hasGmodFiles)throw new Error('No recognizable Garry’s Mod addon folders were found in this ZIP.');
  return {name:'Imported GMod ZIP',description:'Extracted addon files imported from a ZIP archive.',author:'',version:1,addonVersion:1,steamId:'0',required:[],files,total};
}
// Parsing, decompression and CRC checks run off the main thread so the page stays responsive.
let cancelImport=null,cancelled=false;
function readGMA(buffer){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./gma-worker.js',import.meta.url),{type:'module'});
    const done=(error,value)=>{worker.terminate();cancelImport=null;error?reject(error):resolve(value);};
    cancelImport=()=>done(new Error('Cancelled.'));
    worker.onmessage=({data})=>data.error?done(new Error(data.error)):done(null,data.parsed);
    worker.onerror=event=>done(new Error(event.message||'The GMA reader stopped, possibly out of memory.'));
    worker.postMessage(buffer,[buffer]);
  });
}
async function importGMA(buffer,sourceName){
  const parsed=await readGMA(buffer);
  return importParsed(parsed,sourceName);
}
async function importParsed(parsed,sourceName){
  const record={id:crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random(),name:parsed.name,description:parsed.description,author:parsed.author,sourceName,version:parsed.version,addonVersion:parsed.addonVersion,steamId:parsed.steamId,required:parsed.required,total:parsed.total,fileCount:parsed.files.length,files:parsed.files,importedAt:Date.now()};
  const result=await installAddon(record);
  if(result.duplicate)return 'ALREADY INSTALLED: '+result.record.name+'.';
  return 'IMPORTED: '+record.name+' — '+record.fileCount+' files ('+(record.total/1024/1024).toFixed(2)+' MB).'+(parsed.warnings?.length?' WARNING: '+parsed.warnings.join(' '):'');
}
// An already extracted addon folder. Android browsers without folder picking use ZIP instead.
const folderInput=document.getElementById('gma-folder'),folderButton=document.getElementById('gma-folder-import');
if(folderInput&&'webkitdirectory' in folderInput)folderButton.hidden=false;
folderButton?.addEventListener('click',()=>folderInput.click());
folderInput?.addEventListener('change',async()=>{
  const chosen=[...folderInput.files||[]];if(!chosen.length)return;
  try{
    statusBox.textContent='Reading folder…';
    const folder=chosen[0].webkitRelativePath.split('/')[0]||'Imported folder';
    const total=chosen.reduce((sum,file)=>sum+file.size,0);
    if(total>250*1024*1024)throw new Error('Folder exceeds the 250 MB safety limit.');
    const roots=/(^|\/)(lua|models|materials|sound|maps|gamemodes)\//i;
    const files=[];
    for(const file of chosen){
      const parts=file.webkitRelativePath.split('/').slice(1).join('/'),at=parts.search(roots);
      if(at<0)continue;
      files.push({path:parts.slice(parts[at]==='/'?at+1:at),size:file.size,data:await file.arrayBuffer()});
    }
    if(!files.length)throw new Error('No Garry’s Mod addon folders (lua, models, materials, sound, maps) were found.');
    statusBox.textContent=await importParsed({name:folder,description:'Imported from an extracted addon folder.',author:'',version:1,addonVersion:1,steamId:'0',required:[],files,total:files.reduce((sum,file)=>sum+file.size,0)},folder+' · folder')+' Open INSTALLED to inspect.';
  }catch(error){statusBox.textContent='Import failed: '+(error?.message||String(error));}
  folderInput.value='';
  refreshList();
});
// A .vpk set (game content). Its files back up every addon, as mounted game content does in GMod.
async function importVPK(dir,parts){
  const files=await openVPK(dir,parts);
  let chosen=[...files.values()],partial='';
  if(chosen.reduce((sum,file)=>sum+file.size,0)>200*1024*1024){
    // Too big to keep in the browser: take what installed addons and their maps still lack.
    const wanted=new Set();
    for(const addon of await transact('readonly',s=>s.getAll())){
      if(addon.base)continue;
      const manifest=await manifestOf(addon);
      manifest.missing.forEach(path=>wanted.add(path));
      for(const map of manifest.maps){
        try{
          const file=addon.files.find(entry=>entry.path===map.path);
          const bsp=parseBSP(file.data instanceof Blob?await file.data.arrayBuffer():file.data instanceof ArrayBuffer?file.data:file.data.slice().buffer);
          bsp.props.forEach(prop=>wanted.add(prop.model));
          for(const name of bsp.groups.keys())wanted.add('materials/'+name+'.vmt');
        }catch(error){console.warn('Map not scanned:',map.path,error.message);}
      }
    }
    chosen=await pickNeeded(files,wanted);
    partial=' Only the files your installed addons are missing were taken; import the addon first, then this VPK.';
    if(!chosen.length)throw new Error('This VPK is too big to import whole, and holds nothing your installed addons are missing.');
  }
  const data=[];let total=0;
  for(const [index,file] of chosen.entries()){
    if(cancelled)throw new Error('Cancelled.');
    total+=file.size;if(total>250*1024*1024)throw new Error('The needed files exceed the 250 MB safety limit.');
    if(index%100===0)statusBox.textContent='Reading '+dir.name+': '+index+' of '+chosen.length+' files…';
    data.push({path:file.path,size:file.size,data:(await file.read()).buffer});
  }
  const name=dir.name.replace(/(_dir)?\.vpk$/i,'');
  return await importParsed({name,description:'Game content from a VPK.',author:'',version:1,addonVersion:1,steamId:'0',required:[],base:true,files:data,total},dir.name)+partial;
}
const cancelButton=document.getElementById('gma-cancel');
cancelButton?.addEventListener('click',()=>{cancelled=true;cancelImport?.();});
// Every chosen file is installed on its own; a bad one does not stop the others.
fileInput?.addEventListener('change',async()=>{
  const chosen=[...fileInput.files||[]];if(!chosen.length)return;
  importButton.disabled=true;cancelled=false;if(cancelButton)cancelButton.hidden=false;
  const messages=[];
  const attempt=async(name,work)=>{
    if(cancelled)return;
    statusBox.textContent='Reading '+name+'…';
    try{messages.push(await work());}
    catch(error){messages.push('Import failed ('+name+'): '+(error?.message||String(error)));}
  };
  // Files are told apart by what is inside them; the name is only the fallback.
  const kinds=new Map();
  for(const file of chosen)kinds.set(file,detectType(new Uint8Array(await file.slice(0,16).arrayBuffer()),file.name));
  const parts=chosen.filter(file=>/_\d{3}\.vpk$/i.test(file.name));
  const work=chosen.filter(file=>!parts.includes(file));
  if(!work.length&&parts.length)messages.push('Choose the _dir.vpk file together with its numbered parts.');
  for(const [index,file] of work.entries()){
    const label=file.name+(work.length>1?' ('+(index+1)+' of '+work.length+')':'');
    await attempt(label,async()=>{
      const kind=kinds.get(file);
      if(kind==='vpk')return importVPK(file,parts.filter(part=>part.name.toLowerCase().startsWith(file.name.toLowerCase().replace(/(_dir)?\.vpk$/,'')+'_')));
      if(kind==='gma')return importGMA(await file.arrayBuffer(),file.name);
      if(kind==='bsp'){
        const data=await file.arrayBuffer(),name=file.name.replace(/\.[^.]*$/,'');
        return importParsed({name,description:'A single imported map.',author:'',version:1,addonVersion:1,steamId:'0',required:[],files:[{path:'maps/'+name+'.bsp',size:data.byteLength,data}],total:data.byteLength},file.name);
      }
      if(kind!=='zip')throw new Error('Choose .gma, .zip, .vpk or .bsp files.');
      const parsed=await parseExtractedZip(await file.arrayBuffer());
      if(!parsed.archives)return importParsed(parsed,file.name+' · extracted ZIP');
      for(const inner of parsed.archives)await attempt(inner.path,()=>importGMA(inner.data,inner.path.split('/').pop()));
      return 'Finished '+file.name+'.';
    });
  }
  if(cancelled)messages.push('Cancelled. Addons already finished stay installed.');
  if(cancelButton)cancelButton.hidden=true;
  statusBox.textContent=messages.join(' ')+' Open INSTALLED to inspect.';
  importButton.disabled=false;fileInput.value='';
  refreshList();
});
async function refreshList(){try{const addons=await transact('readonly',s=>s.getAll());count.textContent=String(addons.length);list.replaceChildren();if(!addons.length){const p=document.createElement('p');p.className='addons-empty';p.textContent='No addons installed yet.';list.append(p);return;}for(const addon of addons.sort((a,b)=>b.importedAt-a.importedAt)){try{const card=document.createElement('article');card.className='addon-entry';const title=document.createElement('strong');title.textContent=addon.name;const meta=document.createElement('small');meta.textContent=addon.sourceName+' · '+addon.fileCount+' files · '+(addon.total/1024/1024).toFixed(2)+' MB'+(addon.author?' · by '+addon.author:'');const desc=document.createElement('small');desc.textContent=addon.description||'No description supplied.';const report=document.createElement('small');report.textContent=describeAddon(addon);manifestOf(addon).then(m=>{const roles={};for(const model of m.models)roles[model.role]=(roles[model.role]||0)+1;const list=(title,items)=>items.length?' | '+title+': '+items.slice(0,6).join(', ')+(items.length>6?' … ('+items.length+')':''):'';report.textContent+=(m.models.length?' | Models as: '+Object.entries(roles).map(([role,n])=>n+' '+role).join(', '):'')+list('Missing files',m.missing)+list('Unsupported',m.unsupported);}).catch(error=>console.warn('Addon scan failed:',addon.name,error));const files=document.createElement('small');files.textContent='Files: '+addon.files.slice(0,5).map(f=>f.path).join(', ')+(addon.files.length>5?' …':'');const mount=document.createElement('button');const syncMountLabel=()=>{mount.textContent=isAddonMounted(addon.id)?'UNMOUNT':'MOUNT ADDON';};syncMountLabel();mount.addEventListener('click',async()=>{mount.disabled=true;try{if(isAddonMounted(addon.id)){await unmountAddon(addon.id);if(statusBox)statusBox.textContent='UNMOUNTED: '+addon.name;}else{const result=await mountAddon(addon.id);if(statusBox)statusBox.textContent='MOUNTED: '+result.name+' — '+result.fileCount+' virtual files. No files were extracted to your device.';}syncMountLabel();}catch(error){if(statusBox)statusBox.textContent='MOUNT FAILED: '+(error?.message||String(error));}finally{mount.disabled=false;}});const remove=document.createElement('button');remove.textContent='UNINSTALL';remove.addEventListener('click',async()=>{await unmountAddon(addon.id);await deleteAddon(addon.id);refreshList();});card.append(title,meta,desc,report,files,mount,remove);list.append(card);}catch(error){console.warn('Addon card failed:',addon?.name,error);}}}catch(error){list.textContent='Could not load addon library: '+error.message;}}
window.addEventListener('gmod-addon-mounts-changed',()=>refreshList());
refreshList();

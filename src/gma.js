// GMA (Garry's Mod addon) reader: versions 1-3, LZMA-wrapped downloads, CRC checks.
import { lzmaDecodeFile } from './vendor/lzma-decode.js';

const CRC_TABLE=new Uint32Array(256).map((_,n)=>{for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);return n>>>0;});
export function crc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++)crc=CRC_TABLE[(crc^bytes[i])&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function readCString(bytes,state,max=1024*1024){const start=state.offset;let end=start;while(end<bytes.length&&bytes[end]!==0&&end-start<max)end++;if(end>=bytes.length||end-start>=max)throw new Error('Invalid or unterminated GMA text field.');state.offset=end+1;return new TextDecoder().decode(bytes.subarray(start,end));}
export function parseGMA(inputBuffer){
  let buffer=inputBuffer;
  let bytes=new Uint8Array(buffer);
  if(new TextDecoder().decode(bytes.subarray(0,4))!=='GMAD'){
    if(bytes.length<14)throw new Error('Invalid GMA: missing GMAD header and no complete LZMA header.');
    try{const decoded=lzmaDecodeFile(bytes,undefined,{maxSize:250*1024*1024});buffer=decoded.buffer;bytes=new Uint8Array(buffer);}
    catch(error){throw new Error('This file is not a supported GMA archive. LZMA decompression failed: '+(error?.message||String(error)));}
  }
  if(bytes.length<32||new TextDecoder().decode(bytes.subarray(0,4))!=='GMAD')throw new Error('Invalid GMA: decompressed data is missing the GMAD header.');
  const view=new DataView(buffer),state={offset:4};
  const need=n=>{if(!Number.isSafeInteger(n)||n<0||state.offset+n>bytes.length-4)throw new Error('GMA archive is truncated or has invalid lengths.');};
  const u32=()=>{need(4);const n=view.getUint32(state.offset,true);state.offset+=4;return n;};
  const u64=()=>{need(8);const n=view.getBigUint64(state.offset,true);state.offset+=8;return n;};
  const version=bytes[state.offset++];
  if(version<1||version>3)throw new Error('Unsupported GMA version: '+version);
  const steamId=u64().toString(),timestamp=u64().toString(),required=[];
  // The required-content string list was added in GMA v2. Reading it in v1
  // shifts every following field and makes valid older archives look corrupt.
  if(version>=2){
    let requiredEnded=false;
    for(let i=0;i<1000;i++){const item=readCString(bytes,state);if(!item){requiredEnded=true;break;}required.push(item);}
    if(!requiredEnded)throw new Error('GMA required-content list has no terminator.');
  }
  const name=readCString(bytes,state)||'Imported GMA',description=readCString(bytes,state),author=readCString(bytes,state),addonVersion=u32();
  const table=[];let total=0,terminated=false;
  for(let i=0;i<100000;i++){
    const number=u32();if(number===0){terminated=true;break;}
    const rawPath=readCString(bytes,state).replace(/\\/g,'/'),sizeBig=u64(),crc=u32();
    if(sizeBig>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('A file inside this GMA is too large for this browser.');
    const size=Number(sizeBig);
    if(!rawPath||rawPath.startsWith('/')||/^[a-zA-Z]:/.test(rawPath)||rawPath.split('/').some(part=>part==='..'))throw new Error('Unsafe path found in GMA: '+rawPath);
    // Some valid packages prefix paths with ./ or contain repeated separators.
    const path=rawPath.split('/').filter(part=>part&&part!=='.').join('/');
    if(!path)throw new Error('GMA contains an empty file path.');
    total+=size;if(!Number.isSafeInteger(total)||total>250*1024*1024)throw new Error('GMA exceeds the 250 MB import safety limit.');
    table.push({path,size,crc});
  }
  if(!terminated)throw new Error('GMA file table has no end marker or contains too many files.');
  if(!table.length)throw new Error('This GMA contains no files.');
  const dataStart=state.offset,dataEnd=dataStart+total;
  if(dataEnd!==bytes.length-4)throw new Error('GMA file table does not match the archive data length.');
  const warnings=[];
  const archiveCrc=view.getUint32(bytes.length-4,true);
  if(archiveCrc===0)warnings.push('Archive checksum is not recorded (the archive may have been created with -nocrc).');
  else if(archiveCrc!==crc32(bytes.subarray(0,bytes.length-4)))warnings.push('Archive checksum does not match; the archive may be damaged.');
  const files=[];let cursor=dataStart;
  for(const entry of table){
    const data=bytes.slice(cursor,cursor+entry.size);
    if(entry.crc===0)warnings.push('No file CRC was recorded for '+entry.path+'.');
    else if(crc32(data)!==entry.crc)throw new Error('CRC check failed for '+entry.path+'. The addon may be damaged.');
    files.push({path:entry.path,size:entry.size,crc:entry.crc,data:data.buffer});cursor+=entry.size;
  }
  // gmad stores {"description","type","tags"} as JSON in the description field.
  let text=description,type='',tags=[];
  try{const meta=JSON.parse(description);if(meta&&typeof meta==='object'){text=String(meta.description||'');type=String(meta.type||'');tags=Array.isArray(meta.tags)?meta.tags.map(String):[];}}catch{}
  return {version,steamId,timestamp,required,name,description:text==='Description'?'':text,type,tags,author,addonVersion,files,total,warnings};
}

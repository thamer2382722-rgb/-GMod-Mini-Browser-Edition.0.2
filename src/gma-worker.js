import { parseGMA } from './gma.js';
self.onmessage=event=>{
  try{const parsed=parseGMA(event.data);self.postMessage({parsed},parsed.files.map(file=>file.data));}
  catch(error){self.postMessage({error:String(error?.message||error)});}
};

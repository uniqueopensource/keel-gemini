import { parseKeelData, parseStrictJson } from './yaml.mjs';
import { constants } from 'node:fs';
import { lstat, realpath, mkdir, open, readdir, rename, link, unlink } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_BYTES = 1024 * 1024;
const MAX_DEPTH = 32;
const blocked = (s       ) => /^(?:\.git|\.hg|\.svn|node_modules|\.venv|venv|__pycache__|\.ssh|\.aws|\.npmrc|\.netrc|\.env(?:\..*)?|\.pypirc|\.codex|\.agents)$/i.test(s) || /\.(?:pem|key|p12|pfx)$/i.test(s) || /^(?:credentials|secrets)(?:\..*)?$/i.test(s);
function fault(message       )       { return new Error(message); }
function isMissing(e        )         { return !!e && typeof e==='object' && 'code' in e && e.code==='ENOENT'; }
function parts(rel       )          {
 if(typeof rel!=='string' || rel.length>1024 || rel.includes('\\') || rel.includes('\0') || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw fault('Unsafe relative path');
 if(rel==='.' || rel==='') return [];
 const p=rel.split('/');
 if(p.length>MAX_DEPTH || p.some(s=>!s || s==='.' || s==='..' || blocked(s) || /[<>:"|?*\x00-\x1f]/.test(s) || /[. ]$/.test(s) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) throw fault('Unsafe or excluded relative path');
 return p;
}
async function base(root       )                {const abs=resolve(root); const st=await lstat(abs);if(!st.isDirectory()||st.isSymbolicLink())throw fault('Selected root must be an ordinary directory');return realpath(abs);}
export async function safePath(root       ,rel       )                {
 const abs=await base(root);const p=parts(rel);let current=abs;
 for(let i=0;i<p.length;i++){
  current=resolve(current,p[i]);
  try{const st=await lstat(current);if(st.isSymbolicLink())throw fault('Symbolic link or junction is not permitted');if(i<p.length-1&&!st.isDirectory())throw fault('Path parent is not a directory');}
  catch(e){if(!isMissing(e))throw e;}
 }
 const sub=relative(abs,current);if(sub.startsWith('..'+sep)||sub==='..'||isAbsolute(sub))throw fault('Path escaped root');return current;
}
async function safeParent(root       ,rel       )                {const p=parts(rel);if(!p.length)throw fault('File path required');let parent='';for(const s of p.slice(0,-1)){parent=parent?`${parent}/${s}`:s;const dir=await safePath(root,parent);try{await mkdir(dir);}catch(e){if(!(e&&typeof e==='object'&&'code'in e&&e.code==='EEXIST'))throw e;}const st=await lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw fault('Unsafe directory');}return safePath(root,rel);}
export async function readText(root       ,rel       )                {
 if(!parts(rel).length)throw fault('File path required');const file=await safePath(root,rel);const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>MAX_BYTES)throw fault('Only bounded regular files are readable');
 const f=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));try{const s=await f.stat();if(!s.isFile()||s.nlink!==1||s.size>MAX_BYTES)throw fault('Only bounded regular files are readable');const bytes=Buffer.alloc(MAX_BYTES+1);let offset=0;while(offset<bytes.length){const {bytesRead}=await f.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}if(offset>MAX_BYTES)throw fault('File exceeds size limit');return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset));}finally{await f.close();}
}
async function checkDestination(file       ,overwrite        )              {
 try{
  const st=await lstat(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw fault('Destination is not a single-link regular file');
  if(!overwrite)throw fault('Destination exists; no overwrite');
 }catch(e){if(!isMissing(e))throw e;}
}
export async function writeText(root       ,rel       ,content       ,options                     ={})              {
 if(typeof content!=='string'||Buffer.byteLength(content)>MAX_BYTES)throw fault('Text exceeds size limit');
 const file=await safeParent(root,rel);
 const overwrite=options.overwrite===true;
 await checkDestination(file,overwrite);
 const tmp=resolve(dirname(file),`.keel-write-${randomUUID()}.tmp`);
 // Once exclusive creation succeeds, cleanup covers every later failure,
 // including write, synchronization, handle-close and final commit failures.
 // If exclusive creation itself fails, do not unlink a file we did not create.
 const f=await open(tmp,'wx',0o600);
 try{
  try{await f.writeFile(content,'utf8');await f.sync();}
  finally{await f.close();}
  const checked=await safePath(root,rel);
  if(checked!==file)throw fault('Selected destination changed; review and retry');
  await checkDestination(file,overwrite);
  if(overwrite)await rename(tmp,file);else await link(tmp,file);
 }finally{
  // A rename removes the temporary path; ENOENT is expected. Any other
  // cleanup failure is explicitly reported rather than silently ignored.
  try{await unlink(tmp);}
  catch(e){if(!isMissing(e))throw fault('Temporary-file cleanup failed; review the selected local directory');}
 }
}
const MAX_NODES=20000;
const MAX_ITEMS=10000;
const MAX_KEY=256;
const RESERVED_KEYS=new Set(['__proto__','constructor','prototype','<<']);
function validate(value        ,depth=0,budget={nodes:0})      {
 if(depth>MAX_DEPTH)throw fault('Data nested too deeply');
 if(++budget.nodes>MAX_NODES)throw fault('Data node limit exceeded');
 if(value===null||typeof value==='string'||typeof value==='boolean')return;
 if(typeof value==='number'){
  if(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))throw fault('Number must be finite and integers must be safe');
  return;
 }
 if(Array.isArray(value)){
  if(value.length>MAX_ITEMS)throw fault('Too many records');
  if(Object.getPrototypeOf(value)!==Array.prototype)throw fault('Invalid JSON-compatible sequence');
  // Canonical data is dense, ordinary JSON-like data. Do not silently discard
  // sparse entries, accessors, symbols, or additional array properties.
  if(Reflect.ownKeys(value).length!==value.length+1)throw fault('Invalid JSON-compatible sequence');
  for(let i=0;i<value.length;i++){
   const entry=Object.getOwnPropertyDescriptor(value,String(i));
   if(!entry||!entry.enumerable||!('value' in entry))throw fault('Invalid JSON-compatible sequence');
   validate(entry.value,depth+1,budget);
  }
  return;
 }
 if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype){
  const keys=Reflect.ownKeys(value);
  if(keys.length>MAX_ITEMS)throw fault('Too many records');
  for(const k of keys){
   if(typeof k!=='string'||!k||k.length>MAX_KEY||RESERVED_KEYS.has(k)||/[\x00-\x1f\x7f]/.test(k))throw fault('Invalid or reserved data key');
   const entry=Object.getOwnPropertyDescriptor(value,k);
   if(!entry||!entry.enumerable||!('value' in entry))throw fault('Invalid JSON-compatible mapping');
   validate(entry.value,depth+1,budget);
  }
  return;
 }
 throw fault('Invalid JSON-compatible data');
}
function parseDataForPath(rel       ,raw       )         {
 const parsed=/\.ya?ml$/i.test(rel)?parseKeelData(raw):parseStrictJson(raw);
 validate(parsed);
 return parsed;
}
export async function readData(root       ,rel       )                 {
 return parseDataForPath(rel,await readText(root,rel));
}
export async function writeData(root       ,rel       ,data        ,options                     ={})              {
 validate(data);
 const raw=JSON.stringify(data,null,2)+'\n';
 // Preflight the actual serialized bytes through the same parser and
 // structural validation the reader uses, BEFORE any filesystem effects.
 // This keeps numeric, depth, key, node, root-type, and byte limits aligned
 // even when the restricted YAML and JSON formats differ.
 parseDataForPath(rel,raw);
 await writeText(root,rel,raw,options);
}
export async function listFiles(root       ,rel       ,limit=2000)                  {
 if(!Number.isSafeInteger(limit)||limit<1||limit>20000)throw fault('Invalid file limit');const start=await safePath(root,rel);const rootDir=await base(root);const results         =[];let count=0;
 async function walk(dir       ,depth       )              {if(depth>MAX_DEPTH)throw fault('Directory nested too deeply');const st=await lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw fault('Directory not safe');const entries=await readdir(dir,{withFileTypes:true});entries.sort((a,b)=>a.name.localeCompare(b.name,'en'));for(const ent of entries){if(++count>limit*10)throw fault('Directory enumeration limit exceeded');if(blocked(ent.name)||ent.name.startsWith('.')&&ent.name!=='.keel'||ent.isSymbolicLink())continue;const full=resolve(dir,ent.name);const r=relative(rootDir,full).split(sep).join('/');try{parts(r);}catch{continue;}if(ent.isDirectory())await walk(full,depth+1);else if(ent.isFile()){if(results.length>=limit)throw fault('File enumeration limit exceeded');results.push(r);}}}
 await walk(start,0);return results;
}

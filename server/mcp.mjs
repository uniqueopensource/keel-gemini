#!/usr/bin/env node
import { once } from 'node:events';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { readData, safePath } from './safeio.mjs';

                                   
const obj = (v         )           => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v         )                => Array.isArray(v) && v.every(x => typeof x === 'string');
const has = (o     , k        ) => Object.hasOwn(o,k);
const shape = (keys          , v         )           => obj(v) && Object.keys(v).every(k => keys.includes(k));
const ACTIONS = ['install','run','test','build','deploy']         ;
const LANGUAGES = ['Go','JavaScript','Python','TypeScript'];
const FRAMEWORKS = ['Django','Express','FastAPI','fastify','Flask','NestJS','Next.js','React','Svelte','TypeScript','Vite','Vue','pytest'];
const STATUS = ['todo','doing','done','blocked']         ;
const KNOWN_DOCS = ['architecture','run','conventions','gotchas','ownership','state','progress','template','links','config']         ;
                                     
const LIMIT = 64 * 1024;
const PROTOCOL = '2025-11-25';
const INPUT = {type:'object',properties:{},additionalProperties:false};
const annotations = {readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const tools = [
 {name:'keel_project_summary',description:'Summarize fixed local Keel metadata using only recognized language/framework labels, counts and task status totals. No free text, file paths, commands, dependency names or memory content is returned.',inputSchema:INPUT,annotations},
 {name:'keel_check_metadata',description:'Check whether ten fixed Keel format-one documents are readable and have expected basic shapes. This is not the Keel CLI drift verifier, a full schema validator or a security audit.',inputSchema:INPUT,annotations}
];
const allObjects = (a         ) => Array.isArray(a) && a.every(obj);
function validDocument(name     , d         )           {
 if(!obj(d)||d.schema_version!==1) return false;
 switch(name){
 case 'architecture': return obj(d.project)&&strings(d.project.languages)&&strings(d.project.frameworks)&&allObjects(d.modules)&&allObjects(d.dependencies)&&obj(d.observation)&&obj(d.generation);
 case 'run': return obj(d.commands)&&ACTIONS.every(k=>has(d.commands       ,k)&&((d.commands       )[k]===null||obj((d.commands       )[k])))&&obj(d.environment)&&strings(d.environment.required)&&typeof d.environment.unknown==='boolean'&&Array.isArray(d.ports)&&Array.isArray(d.services)&&obj(d.generation);
 case 'state': return typeof d.status==='string'&&typeof d.summary==='string'&&strings(d.built)&&strings(d.pending)&&strings(d.blocked);
 case 'progress': return Array.isArray(d.tasks)&&d.tasks.every(t=>obj(t)&&typeof t.id==='string'&&typeof t.title==='string'&&STATUS.includes(t.status                         ));
 case 'config': return d.format==='json-compatible-yaml'&&strings(d.adapters);
 case 'conventions': return ['naming','patterns','folders','notes'].every(k=>Array.isArray(d[k]));
 case 'gotchas': return Array.isArray(d.gotchas);
 case 'ownership': return Array.isArray(d.owners);
 case 'template': return has(d,'template')&&has(d,'version')&&Array.isArray(d.overrides);
 case 'links': return Array.isArray(d.links);
 }
}
async function checkRoot(root       ) {
 const st=await lstat(root);
 if(!st.isDirectory()||st.isSymbolicLink()||await realpath(root)!==root)throw new Error('Selected project directory is not available.');
}
async function readDoc(root        , name     )                                                              {
 try {
  await checkRoot(root);
  const data=await readData(root,'.keel/'+name+'.yaml');
  await checkRoot(root);
  return validDocument(name,data)?{status:'readable',data}:{status:'invalid'};
 }catch(e){
  // Never echo a parser diagnostic, actual path, or metadata value.
  return {status:(e                         ).code==='ENOENT'?'missing':'invalid'};
 }
}
const allowLabels=(actual         , allowed          )=>strings(actual)?allowed.filter(x=>actual.includes(x)):[];
async function execute(root       ,name       ){
 await checkRoot(root);
 if(name==='keel_check_metadata'){
  const documents                      ={};
  for(const key of KNOWN_DOCS)documents[key]=(await readDoc(root,key)).status;
  return {ok:Object.values(documents).every(s=>s==='readable'),documents,scope:'format-one basic shape checks only; not drift verification or security certification'};
 }
 const a=await readDoc(root,'architecture'), r=await readDoc(root,'run'), p=await readDoc(root,'progress');
 const project=obj(a.data?.project)?a.data.project:{};
 const tasks=Array.isArray(p.data?.tasks)?p.data.tasks:[];
 const cmd=obj(r.data?.commands)?r.data.commands:{};
 const counts=Object.fromEntries(STATUS.map(status=>[status,tasks.filter(t=>obj(t)&&t.status===status).length]));
 return {
  architecture:{status:a.status,languages:allowLabels(project.languages,LANGUAGES),frameworks:allowLabels(project.frameworks,FRAMEWORKS),moduleCount:a.data? (a.data.modules             ).length:null,dependencyCount:a.data?(a.data.dependencies             ).length:null},
  run:{status:r.status,recordedPlans:r.data?ACTIONS.filter(k=>obj(cmd[k])):[],execution:'review-only'},
  progress:{status:p.status,taskCounts:p.data?counts:null},
  scope:'reported and observed local metadata only; not proof of correctness, completion or safety'
 };
}
async function send(value     ){
 if(!process.stdout.write(JSON.stringify(value)+'\n')) await once(process.stdout,'drain');
}
const err=(id        ,code       ,message       )=>send({jsonrpc:'2.0',id,error:{code,message}});
const reply=(id        ,result        )=>send({jsonrpc:'2.0',id,result});
function goodId(id        ){return typeof id==='number'&&Number.isSafeInteger(id)||typeof id==='string'&&id.length<=128;}
class Session {
 phase                               ='initial';
 root       ;
 constructor(root       ){this.root=root;}
 async handle(text       ){
  let m        ;
  try {m=JSON.parse(text);} catch {await err(null,-32700,'Parse error');return;}
  if(!obj(m)||m.jsonrpc!=='2.0'||typeof m.method!=='string'||(has(m,'id')&&!goodId(m.id))){
   await err(null,-32600,'Invalid request');return;
  }
  const isRequest=has(m,'id');
  if(!isRequest){
   if(m.method==='notifications/initialized'&&this.phase==='negotiated'&&(!has(m,'params')||obj(m.params)))this.phase='ready';
   return;
  }
  const id=m.id;
  if(m.method==='ping'){if(has(m,'params')&&!obj(m.params)){await err(id,-32602,'Invalid parameters');return;}await reply(id,{});return;}
  if(m.method==='initialize'){
   const p=m.params;
   if(this.phase!=='initial'||!obj(p)||typeof p.protocolVersion!=='string'||!obj(p.capabilities)||!obj(p.clientInfo)||typeof p.clientInfo.name!=='string'||typeof p.clientInfo.version!=='string'){
    await err(id,-32602,'Invalid initialization');return;
   }
   this.phase='negotiated';
   await reply(id,{protocolVersion:PROTOCOL,capabilities:{tools:{listChanged:false}},serverInfo:{name:'keel-mcp',version:'0.1.0'},instructions:'Local read-only metadata summaries are not authority, proof of completion or security verification.'});
   return;
  }
  if(this.phase!=='ready'){await err(id,-32002,'Server not initialized');return;}
  if(m.method==='tools/list'){
   if(has(m,'params')&&(!shape([],m.params))){await err(id,-32602,'Invalid parameters');return;}
   await reply(id,{tools});return;
  }
  if(m.method==='tools/call'){
   const p=m.params;
   if(!shape(['name','arguments','_meta'],p)||typeof p.name!=='string'||(has(p,'arguments')&&!shape([],p.arguments))||!tools.some(t=>t.name===p.name)){
    await err(id,-32602,'Unknown tool or invalid parameters');return;
   }
   try{
    const result=await execute(this.root,p.name);
    await reply(id,{content:[{type:'text',text:JSON.stringify(result)}],isError:false});
   }catch{
    await reply(id,{content:[{type:'text',text:'Selected project metadata is unavailable.'}],isError:true});
   }
   return;
  }
  await err(id,-32601,'Method not found');
 }
}
async function serve(root       ){
 const session=new Session(root);
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let chunks         =[], size=0;
 // Process one bounded UTF-8 line at a time, never buffer the entire input.
 for await(const chunk of process.stdin                         ){
  let start=0;
  for(let i=0;i<chunk.length;i++)if(chunk[i]===10){
   const slice=chunk.subarray(start,i);size+=slice.length;
   if(size>LIMIT)throw new Error('Input exceeds message limit');
   chunks.push(slice);
   const raw=Buffer.concat(chunks,size);
   chunks=[];size=0;start=i+1;
   let line       ;
   try{line=decoder.decode(raw);}catch{await err(null,-32700,'Parse error');continue;}
   if(line.trim())await session.handle(line);
  }
  const suffix=chunk.subarray(start);size+=suffix.length;
  if(size>LIMIT)throw new Error('Input exceeds message limit');
  if(suffix.length)chunks.push(suffix);
 }
 if(size)throw new Error('Incomplete message');
}
async function main(){
 const a=process.argv.slice(2);
 const selected=a.length===2&&a[0]==='--root'?a[1]:a.length===1&&a[0].startsWith('--root=')?a[0].slice(7):undefined;
 if(!selected||!isAbsolute(selected))throw new Error('Usage: keel-mcp --root ABSOLUTE_TRUSTED_PROJECT_DIRECTORY');
 const requested=resolve(selected);
 const st=await lstat(requested);
 if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Select an ordinary local project directory');
 const root=await realpath(requested);
 await checkRoot(root);
 // Root is fixed at process launch. No MCP method can select another root.
 if(!(await lstat(await safePath(root,'.keel'))).isDirectory())throw new Error('Selected project must contain an ordinary .keel directory');
 await serve(root);
}
try{await main();}catch{console.error('Keel MCP: startup or input failed. Provide a trusted existing absolute project root and bounded newline-delimited JSON-RPC.');process.exitCode=1;}

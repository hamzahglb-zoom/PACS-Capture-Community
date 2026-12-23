import {plan} from './study.js';

// Only checkpoint jobs with a standard, unsigned WADO endpoint.
// Never persist a raw viewer URL, an auth parameter or a patient label.
export function checkpoint(state){
  const {active,pending,collecting=[]}=state.transfers;
  const work=[active,...pending].filter(Boolean);
  const studies=[];
  let excluded=0;
  for(const e of state.studies){
    if(!work.some(t=>t.study===e.id)&&!collecting.includes(e.id))continue;
    try{
      if(new URL(e.viewer).origin!==e.viewer||new URL(e.server).origin!==e.server)throw Error();
      const pairs=e.urls.map(raw=>{
        const u=new URL(raw),p=u.searchParams;
        if(!/^\/wado\/?$/i.test(u.pathname)||u.pathname!==new URL(e.urls[0]).pathname)throw Error();
        return [p.get('seriesUID'),p.get('objectUID')];
      });
      const observed={study:e.study,pairs};
      plan(e,observed);
      const full=work.some(t=>t.study===e.id&&t.fullId);
      if(full)plan(e,e.list);
      studies.push({viewer:e.viewer,server:e.server,id:e.id,ref:e.ref,study:e.study,time:e.time,
        endpoint:new URL(e.urls[0]).pathname,observed,list:full?e.list:null,listId:full?e.listId:null});
    }catch{excluded++}
  }
  const accepted=t=>studies.some(e=>e.id===t.study);
  return {excluded,data:studies.length?{studies,transfers:{paused:true,recovered:true,
    pending:work.filter(accepted),collecting:collecting.filter(study=>accepted({study}))}}:null};
}
export function unpack(data){
  const studies=data.studies.map(({observed,endpoint,...e})=>{
    if(!/^\/wado\/?$/i.test(endpoint)||e.server!==new URL(e.server).origin||e.viewer!==new URL(e.viewer).origin)throw Error();
    const urls=observed.pairs.map(([s,o])=>e.server+endpoint+'?requestType=WADO&studyUID='+e.study+
      '&seriesUID='+s+'&objectUID='+o+'&contentType=application/dicom');
    const entry={...e,urls,key:JSON.stringify([e.viewer,e.server,e.study])};
    plan(entry,observed);
    if(e.list)plan(entry,e.list);
    return entry;
  });
  return {studies,transfers:data.transfers,isActive:false};
}
let dbPromise;
function database(){
  return dbPromise??=new Promise((resolve,reject)=>{
    const r=indexedDB.open('pacs-pending',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('queue');
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
}
async function transact(write,fn){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('queue',write?'readwrite':'readonly');
    const r=fn(tx.objectStore('queue'));
    tx.oncomplete=()=>resolve(r.result);
    tx.onabort=()=>reject(tx.error);
  });
}
export async function seal(data){
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bytes=new TextEncoder().encode(JSON.stringify(data));
  const body=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes);
  return {key,iv,body};
}
export async function unseal(record){
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv},record.key,record.body);
  return JSON.parse(new TextDecoder().decode(bytes));
}
let chain=Promise.resolve(),revision=0;
export function savePending(state){
  const n=++revision;
  chain=chain.catch(()=>{}).then(async()=>{
    if(n!==revision)return;
    const {data,excluded}=state?checkpoint(state):{data:null,excluded:0};
    const record=data?await seal(data):null;
    if(n!==revision)return;
    await transact(true,s=>record?s.put(record,'pending'):s.delete('pending'));
    return excluded;
  });
  return chain;
}
export async function recover(){
  const record=await transact(false,s=>s.get('pending'));
  return record?unpack(await unseal(record)):null;
}

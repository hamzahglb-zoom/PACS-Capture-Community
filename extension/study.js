import {splitCapture} from './downloads.js';

const MAX = 20000;
const MAX_BYTES = 64*1024*1024;
const valid = v => typeof v==='string' && v.length<=64 && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))+$/.test(v);
export function normalize(rows){
  if(!Array.isArray(rows)||rows.length<1||rows.length>MAX)throw Error('Choose a JSON array of 1 to 20,000 instances.');
  let study;
  const seen=new Set();
  const pairs=rows.map(row=>{
    function read(name,code){
      const field=row?.[code], simple=row?.[name];
      if(field!==undefined && (!Array.isArray(field?.Value)||field.Value.length!==1||
         (field.vr!==undefined&&field.vr!=='UI')||(simple!==undefined&&simple!==field.Value[0])))
        throw Error('Invalid or conflicting DICOM identifiers.');
      const value=field!==undefined?field.Value[0]:simple;
      if(!valid(value))throw Error('Each record needs study, series and SOP instance UIDs.');
      return value;
    }
    const id=read('StudyInstanceUID','0020000D');
    if(study && study!==id)throw Error('The list mixes studies.');
    study=id;
    const series=read('SeriesInstanceUID','0020000E'),sop=read('SOPInstanceUID','00080018');
    if(seen.has(sop))throw Error('The list repeats an instance.');
    seen.add(sop);
    return [series,sop];
  });
  return {study,pairs};
}

// Recognize only an unfiltered, study-scoped instance list on the approved server.
export function listSource(raw,entry){
  try{
    const u=new URL(raw);
    if(!entry||u.origin!==entry.server||u.username||u.password||u.hash||!valid(entry.study))return null;
    const path=u.pathname.match(/^\/(?:[a-zA-Z0-9_-]+\/)*studies\/([0-9.]+)\/instances\/?$/);
    if(!path||path[1]!==entry.study)return null;
    for(const [key,value] of u.searchParams)
      if(key!=='includefield'||! /^(?:0020000D|0020000E|00080018|StudyInstanceUID|SeriesInstanceUID|SOPInstanceUID)$/i.test(value))return null;
    return u.href;
  }catch{return null}
}

export async function readList(url){
  const res=await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(30000),headers:{Accept:'application/dicom+json, application/json'}});
  if(res.status!==200||res.redirected||!/^application\/(?:dicom\+)?json(?:;|$)/i.test(res.headers.get('content-type')||'')||
     ['warning','content-range','link'].some(h=>res.headers.has(h)))
    throw Error('Unavailable or possibly partial response. Import the full authorised list instead.');
  const reader=res.body.getReader(), decoder=new TextDecoder();
  let size=0, text='';
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>MAX_BYTES){await reader.cancel();throw Error('List exceeds 64 MB.')}
    text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
}

export function plan(entry,list){
  if(!entry||!valid(list?.study)||entry.study!==list.study)throw Error('The list does not match this study.');
  if(!Array.isArray(list.pairs)||!list.pairs.length||list.pairs.length>MAX)throw Error('Invalid list size.');
  const instances=new Map(), series=new Set();
  for(const pair of list.pairs){
    if(!Array.isArray(pair)||pair.length!==2||!pair.every(valid)||instances.has(pair[1]))throw Error('Invalid or repeated instance.');
    instances.set(pair[1],pair[0]);series.add(pair[0]);
  }
  let endpoint;
  const observed=new Set();
  for(const raw of entry.urls){
    const u=new URL(raw), p=u.searchParams, sop=p.get('objectUID');
    if(u.origin!==entry.server||u.username||u.password||u.hash||
        !/^\/(?:[a-zA-Z0-9_.-]+\/)*wado\/?$/i.test(u.pathname)||
        [...p].length!==5||p.get('studyUID')!==entry.study||p.get('requestType')!=='WADO'||
        p.get('contentType')!=='application/dicom'||!p.has('seriesUID')||!sop||
        (endpoint&&endpoint!==u.origin+u.pathname))
      throw Error('Requires a standard unsigned WADO request without extra parameters. Use normal capture for this viewer.');
    if(instances.get(sop)!==p.get('seriesUID'))throw Error('The list omits or conflicts with a captured image.');
    endpoint=u.origin+u.pathname;observed.add(sop);
  }
  if(!endpoint)throw Error('Capture one DICOM image first.');
  const urls=list.pairs.map(([seriesUID,objectUID])=>endpoint+'?requestType=WADO&studyUID='+entry.study+
    '&seriesUID='+seriesUID+'&objectUID='+objectUID+'&contentType=application/dicom');
  splitCapture(urls,[entry.server]);
  return {urls,series:series.size,observed:observed.size};
}

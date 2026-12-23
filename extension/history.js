import {normalize,readList} from './study.js';
const el=id=>document.getElementById(id);
const send=(action,fields={})=>chrome.runtime.sendMessage({type:'TRANSFERS',action,...fields});
const native=(command,key)=>chrome.runtime.sendNativeMessage('org.pacscapture.community',{command,key});
const note=msg=>{el('note').textContent=msg};
const tag=(name,text,cls='')=>{const x=document.createElement(name);x.textContent=text;x.className=cls;return x};
function button(label,fn,primary=false){
  const x=tag('button',label,primary?'primary':'');
  x.onclick=async()=>{
    x.disabled=true;note('');
    try{await fn()}catch{note('Operation failed. Check the native connection and local folder.')}
    finally{x.disabled=false}
  };
  return x;
}
function card(area,title,detail){
  const row=tag('article',''),info=tag('div','','info'),name=tag('strong',title);
  const actions=tag('div','','actions'),result=tag('div','','result');
  info.append(name,tag('p',detail));row.append(info,actions,result);el(area).append(row);
  return {row,actions,name,result};
}
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),
  b=>b.toString(16).padStart(2,'0')).join('');
export async function inventory(rows,key){
  if(!Array.isArray(rows)||!rows.length)throw Error();
  const ids=new Set(),seen=new Set();
  let study;
  for(const r of rows){
    const read=(name,code)=>{
      const val=r[name]??r[code]?.Value?.[0];
      if(typeof val!=='string'||val.length>64||!/^\d+(\.\d+)+$/.test(val))throw Error();
      return val;
    };
    const uid=read('StudyInstanceUID','0020000D');
    if(study&&study!==uid)throw Error();
    study=uid;
    const series=read('SeriesInstanceUID','0020000E'),sop=read('SOPInstanceUID','00080018');
    if(seen.has(sop))throw Error();
    seen.add(sop);ids.add(series+'/'+sop);
  }
  if((await digest(study)).slice(0,12)!==key)throw Error();
  return {count:ids.size,digest:await digest([...ids].sort().join('\n'))};
}
function verify(key,result){
  const pick=document.createElement('input');pick.type='file';pick.accept='.json';
  pick.onchange=async()=>{
    let list;
    try{
      if(pick.files[0].size>64*1024*1024)throw Error();
      list=await inventory(JSON.parse(await pick.files[0].text()),key);
    }catch{result.textContent='Check that this is a single, matching study list with unique instances (up to 64 MB).';return}
    result.textContent='Checking saved DICOM files…';
    try{
      const audit=await native('audit_study',key);
      if(!audit.digest)throw Error();
      result.textContent=audit.count===list.count&&audit.digest===list.digest?
        'Exact match to supplied list · '+list.count+' instances':
        'Mismatch · '+audit.count+' saved, '+list.count+' listed. Check series and images in the viewer.';
    }catch{result.textContent='Could not validate this folder. Finish active transfers and check the files.'}
  };
  pick.click();
}
async function fullStudy(t,file){
  const target={study:t.study,ref:t.ref};
  let rows;
  note('Checking instance list…');
  try{
    if(file){
      if(file.size>64*1024*1024)throw Error();
      rows=JSON.parse(await file.text());
    }else{
      const source=await send('source',target);
      if(!source?.url)return note(source?.error||'Viewer list unavailable.');
      rows=await readList(source.url);
    }
  }catch{return note('Cannot read a full instance list. Use a matching PACS JSON export or normal capture.')}
  let list;
  try{list=normalize(rows)}catch(err){return note(err.message)}
  const preview=await send('preview',{...target,list});
  if(!preview?.success)return note(preview?.error||'Check this study and the approved site.');
  note('');
  if(!confirm('Study '+t.study+' · '+preview.series+' series · '+preview.count+' listed instances\n'+
    preview.observed+' already observed in this capture.\n\nDownload all listed instances? Only use an authorised list. Existing validated files will be skipped.'))return;
  const reply=await send('full',{...target,list});
  if(!reply?.success)return note(reply?.error||'Could not queue this list.');
  note('Study '+t.study+' queued from the supplied list. Check the result against the source.');
  await run();
}
function chooseList(t){
  const f=document.createElement('input');f.type='file';f.accept='.json';
  f.onchange=()=>{if(f.files.length)fullStudy(t,f.files[0]).catch(()=>note('Could not queue this study.'))};
  f.click();
}
function size(n){
  if(!Number.isFinite(n))return '';
  return n>=1073741824?(n/1073741824).toFixed(2)+' GiB':(n/1048576).toFixed(1)+' MiB';
}
function comparison(r){
  if(!Number.isInteger(r.missing))return '';
  return r.missing||r.extra?' / '+r.missing+' missing ('+(r.missingSeries||0)+' whole series), '+r.extra+' extra vs list':' / Exact list match';
}
async function space(){
  try{
    const {free}=await native('disk_space');
    el('space').textContent=size(free)?size(free)+' free on storage drive':'Free space unavailable';
  }catch{el('space').textContent='Free space unavailable'}
}
function record(r){
  const title='Study '+r.study+' · '+new Date(r.date).toLocaleString();
  const {actions,name,result}=card('records',title,
    [r.status==='completed'?(r.fullId?'List saved · '+r.total+' listed':'Capture saved'):r.status,r.success+' downloaded',r.skipped+' skipped',r.failed+' failed',
      r.files+' in folder at finish'+(size(r.bytes)?' / '+size(r.bytes):'')+comparison(r)].join(' · '));
  if(r.key){
    const reveal=button('Show label',async()=>{
      if(name.textContent!==title){name.textContent=title;reveal.textContent='Show label';return}
      const reply=await native('study_label',r.key);
      if(!reply.label)throw Error();
      name.textContent=reply.label;reveal.textContent='Hide label';
    });
    actions.append(reveal,button('Verify list',()=>verify(r.key,result)),button('Open folder',async()=>{
      if(!(await native('open_study',r.key)).opened)throw Error();
    },true));
  }
  if(!['completed','delegated'].includes(r.status))actions.append(button('Retry missing',()=>run('retry',{id:r.id})));
}
let previous='',previousHistory='';
async function run(action='list',fields={},force=true){
  try{
    const data=await send(action,fields);
    if(!data?.success){note(data?.error||'Reload this extension.');return}
    el('remember').checked=!!data.remember;
    el('recovery').textContent=data.recoveryNote||'';
    el('resumeNote').textContent=data.paused?'Downloads paused. Review queued studies and select Resume downloads.':'';
    const value=JSON.stringify(data);
    if(!force&&value===previous)return;
    previous=value;
    el('hold').textContent=(data.paused?'Resume':'Pause');
    el('hold').onclick=()=>run('pause',{enabled:!data.paused});
    el('automatic').checked=data.automatic;el('keep').checked=data.keep;
    el('studyTitle').textContent='Studies ('+data.captures.length+')';
    el('past').textContent='Recent downloads ('+data.history.length+')';
    const expanded=new Set(Array.from(el('captures').querySelectorAll('details[open]'),x=>x.dataset.ref));
    for(const id of ['queue','captures'])el(id).replaceChildren();
    if(data.current)card('queue','Study '+data.current.study,data.paused?'Paused':'Downloading').actions.append(
      button('Cancel',()=>chrome.runtime.sendMessage({type:'CANCEL_DOWNLOAD'})));
    for(const t of data.pending)card('queue','Study '+t.study,'Queued').actions.append(
      button('Remove',()=>run('remove',{study:t.study})));
    for(const t of [...data.captures].reverse()){
      const title='Study '+t.study;
      const n=t.detected.reduce((a,b)=>a+b,0);
      const summary=[n?n.toLocaleString()+' images':t.count+' requests',t.detected.length+' series'];
      if(Number.isInteger(t.files))summary.push(t.files.toLocaleString()+' in folder');
      if(size(t.bytes))summary.push(size(t.bytes));
      const {actions,result,name,row}=card('captures',title,summary.join(' \u00b7 '));
      const more=tag('details','','more'),tools=tag('div','','actions');
      more.dataset.ref=t.ref;more.open=expanded.has(t.ref);
      row.append(more);more.append(tools);
      const toggle=button(more.open?'Less':'Details',()=>{more.open=!more.open;toggle.textContent=more.open?'Less':'Details'});
      const label=tag('summary','Study details');label.hidden=true;more.prepend(label);
      actions.append(toggle);
      const queued=data.pending.some(x=>x.study===t.study)||data.current?.study===t.study;
      const save=button(queued?'Queued':'Download',()=>run('add',{study:t.study}),!t.key);
      save.disabled=queued;
      if(t.key){
        const reveal=button('Show label',async()=>{
          if(name.textContent!==title){name.textContent=title;reveal.textContent='Show label';return}
          const reply=await native('study_label',t.key);
          if(!reply.label)throw Error();
          name.textContent=reply.label;reveal.textContent='Hide label';
        });
        more.ontoggle=()=>{if(!more.open){name.textContent=title;reveal.textContent='Show label'}};
        tools.append(reveal,save);
        actions.append(button('Open folder',async()=>{
          if(!(await native('open_study',t.key)).opened)throw Error();
        },true));
      }else actions.append(save);
      if(t.hasSource)tools.append(button('Full study',()=>fullStudy(t),true));
      tools.append(button('Import list',()=>chooseList(t)));
      if(t.missing!==undefined)result.append(tag('p','List check'+comparison(t)));
      if(t.detected.length){
        more.append(tag('p','Captured images by series'));
        const grid=tag('div','','series');
        t.detected.forEach((count,i)=>grid.append(tag('div','Series '+(i+1)+' \u00b7 '+count)));
        more.append(grid);
      }
      if(t.series?.length){
        more.append(tag('p','Latest batch \u00b7 saved or validated'));
        const grid=tag('div','','series');
        t.series.forEach(([total,saved,failed],i)=>{
          const cell=tag('div','Group '+(i+1)+' \u00b7 '+saved+' / '+total+(failed?' \u00b7 '+failed+' failed':''));
          const bar=tag('progress','');bar.max=total;bar.value=saved;
          cell.append(bar);grid.append(cell);
        });
        more.append(grid);
      }
    }
    if(!data.captures.length)el('captures').append(tag('p','Open a study in your viewer to start capturing.'));
    const records=JSON.stringify(data.history);
    if(records!==previousHistory){
      previousHistory=records;el('records').replaceChildren();
      for(const row of data.history)record(row);
      if(!data.history.length)el('records').append(tag('p','No download history.'));
    }
  }catch{note('Cannot load downloads. Refresh after reloading the extension.')}
}
if(typeof document!=='undefined'){
  el('clear').onclick=()=>{if(confirm('Clear history? DICOM files will remain.'))run('clear')};
  el('keep').onchange=e=>{
    if(!e.target.checked&&!confirm('Clear history and keep future records only in this session?')){e.target.checked=true;return}
    run('keep',{enabled:e.target.checked});
  };
  el('automatic').onchange=e=>{
    if(e.target.checked&&!confirm('Automatically save newly captured DICOM files to the selected folder on approved sites until disabled?')){e.target.checked=false;return}
    run('auto',{enabled:e.target.checked});
  };
  el('remember').onchange=e=>{
    if(e.target.checked&&!confirm('Keep unfinished jobs on this device? Standard /wado study and instance identifiers are encrypted in this Chrome profile. Anyone using your profile may resume them. Use only approved devices.')){e.target.checked=false;return}
    run('remember',{enabled:e.target.checked});
  };
  space();setInterval(()=>{if(!document.hidden)space()},60000);
  el('refresh').onclick=()=>{space();run()};el('sites').onclick=()=>chrome.runtime.openOptionsPage();
  run();setInterval(()=>{if(!document.hidden)run('list',{},false)},1200);
}

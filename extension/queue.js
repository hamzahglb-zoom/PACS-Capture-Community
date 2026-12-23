import {plan} from './study.js';
export function createQueue({entries, start, persist, notify, schedule, storage, wait=150, hold=()=>{}, progress=()=>({})}) {
  let current=null, pending=[], automatic=false, history=[], keep=false;
  const timers=new Map(), completed=new WeakMap(), last=new WeakMap();
  let paused=false;
  const counts=new WeakMap();
  // Index only new requests. Rebuild after a session restore.
  function observeUrl(cache,raw){
    try{
      const p=new URL(raw).searchParams, s=p.get('seriesUID'), o=p.get('objectUID');
      if(!s||!o)return;
      if(!cache.groups.has(s))cache.groups.set(s,{number:cache.groups.size+1,ids:new Set()});
      const row=cache.groups.get(s);
      if(!row.ids.has(o)){
        row.ids.add(o); cache.total++;cache.latest=row;
      }
    }catch{}
  }
  function index(entry){
    let cache=counts.get(entry);
    if(!cache||cache.urls!==entry.urls||cache.size>entry.urls.size){
      cache={urls:entry.urls,groups:new Map(),total:0,size:0,position:0};
      counts.set(entry,cache);
    }
    if(cache.size!==entry.urls.size){
      for(const raw of entry.urls)if(++cache.position>cache.size)observeUrl(cache,raw);
      cache.size=entry.urls.size;cache.position=0;
    }
    return cache;
  }
  function detected(entry){
    return Array.from(index(entry).groups.values(),row=>row.ids.size);
  }
  function monitor(entry){
    if(!entry)return null;
    const c=index(entry);
    return {images:c.total,series:c.groups.size,latest:c.latest?.number,
      latestCount:c.latest?.ids.size,files:last.get(entry)?.files};
  }
  const find=id=>[...entries.values()].find(x=>x.id===id);
  const item=t=>({study:t.entry.id,count:t.count,automatic:t.automatic,fullId:t.fullId});
  const save=async()=>{
    try{await storage.local.set({pacsRecords:keep?history:[],keepRecords:keep})}
    catch{notify('Could not save download history.')}
  };
  function pump(){
    if(paused||current||!pending.length)return;
    current=pending.shift();
    if(current.automatic){
      current.count=current.entry.urls.size;
      clearTimeout(timers.get(current.entry.id));timers.delete(current.entry.id);
    }
    const {entry,count}=current;
    if(current.fullId){
      try{
        if(entry.listId!==current.fullId)throw Error();
        start(entry,plan(entry,entry.list).urls,{listed:true});
      } catch {
        notify('The study changed. Recheck the source list.');
        finish({status:'failed'});
      }
    }else {
      const saved=completed.get(entry);
      current.offset=current.automatic && saved && saved.count<count ? saved.count : 0;
      start(entry,[...entry.urls].slice(current.offset,count),{incremental:current.offset>0});
    }
  }
  function full(entry,list,existingId){
    if(current?.entry===entry&&current.fullId||pending.some(t=>t.entry===entry&&t.fullId))return false;
    const fullId=existingId||crypto.randomUUID();
    entry.listId=fullId;entry.list=list;
    clearTimeout(timers.get(entry.id));timers.delete(entry.id);
    pending=pending.filter(t=>t.entry!==entry);
    pending.push({entry,count:list.pairs.length,automatic:false,fullId});
    pump();persist();notify();return true;
  }
  function enqueue(entry,background=false,count=entry?.urls.size){
    if(!entry || !count || !entries.has(entry.key))return false;
    clearTimeout(timers.get(entry.id));timers.delete(entry.id);
    if(current?.entry===entry && !current.fullId && current.count>=count)return false;
    if(background && (current?.entry===entry&&current.fullId||pending.some(t=>t.entry===entry&&t.fullId))){
      try{plan(entry,entry.list);return false}catch{}
    }
    const old=pending.find(t=>t.entry===entry&&!t.fullId);
    if(old){
      old.count=Math.max(old.count,count);
      if(!background)old.automatic=false;
    }else pending.push({entry,count,automatic:background});
    pump();persist();notify();return true;
  }
  function observed(entry,raw){
    const c=counts.get(entry);
    if(raw&&c&&c.urls===entry.urls&&c.size+1===entry.urls.size){
      observeUrl(c,raw);c.size++;
    }
    if(!automatic||timers.has(entry.id))return;
    timers.set(entry.id,setTimeout(()=>schedule(()=>{
      if(automatic&&timers.has(entry.id))enqueue(entry,true);
    }),wait));
  }
  function disable(){
    for(const timer of timers.values())clearTimeout(timer);
    timers.clear();
    pending=pending.filter(t=>!t.automatic);
  }
  function finish(job){
    if(!current)return;
    const finished=current;
    current=null;
    const {entry,count}=finished;
    last.set(entry,{files:job.desktop_count,series:job.series,key:job.folder_key,bytes:job.folder_bytes,missingSeries:job.missingSeries,missing:job.missing,extra:job.extra});
    let added=job.success||0, skipped=job.skipped||0, total=job.total||0;
    if(finished.automatic && (job.status==='completed')){
      const prev=finished.offset?completed.get(entry):null;
      if(prev){added+=prev.added;skipped+=prev.skipped;total+=prev.total}
      completed.set(entry,{count,added,skipped,total});
      history=history.filter(r=>!(r.ref===entry.ref && r.live && r.status===job.status));
    }else if(!finished.automatic)completed.delete(entry);
    history.unshift({live:finished.automatic,id:crypto.randomUUID(),date:Date.now(),study:entry.id,ref:entry.ref,fullId:finished.fullId,
      key:job.folder_key||null,count,status:job.status,total,success:added,bytes:job.folder_bytes,missingSeries:job.missingSeries,missing:job.missing,extra:job.extra,
      skipped,failed:job.failed||0,files:job.desktop_count||0});
    history=history.slice(0,50);
    if(job.status==='cancelled'||job.status==='failed'||job.status==='partial'){
      // Keep later observations available for the same study's retry.
      if(!finished.fullId && finished.automatic && job.status!=='cancelled')
        history[0].count=entry.urls.size;
      clearTimeout(timers.get(entry.id));timers.delete(entry.id);
      pending=pending.filter(x=>x.entry!==entry||!x.automatic);
    }
    schedule(async()=>{await save();pump();await persist();notify()});
  }
  async function command(m){
    if(m.action==='pause'){
      paused=m.enabled===true; hold(paused); pump();
    }else if(m.action==='auto'){
      automatic=m.enabled===true;
      if(!automatic)disable();
      await storage.local.set({backgroundDownloads:automatic});
    }else if(m.action==='add'){
      if(!enqueue(find(m.study)))return {error:'Already active or no capture.'};
    }else if(m.action==='retry'){
      const row=history.find(x=>x.id===m.id);
      const entry=row&&find(row.study);
      if(!entry||!row.ref||entry.ref!==row.ref||
          !(row.fullId ? entry.listId===row.fullId && full(entry,entry.list,row.fullId) : enqueue(entry,false,row.live?entry.urls.size:row.count)))
        return {error:'Capture unavailable or already active. Reopen the study.'};
    }else if(m.action==='remove'){
      pending=pending.filter(x=>x.entry.id!==m.study);
    }else if(m.action==='clear'){
      history=[];await save();
    }else if(m.action==='keep'){
      keep=m.enabled===true;
      if(!keep)history=[];
      await save();
    }else if(m.action!=='list')return {error:'Unknown action.'};
    if(m.action!=='list'){await persist();notify()}
    const live=progress();
    return {success:true,automatic,paused,keep,current:current&&item(current),pending:pending.map(item),
      captures:[...entries.values()].filter(x=>x.urls.size).map(x=>({study:x.id,ref:x.ref,hasSource:!!x.listURL,count:x.urls.size,
        detected:detected(x),files:last.get(x)?.files,bytes:last.get(x)?.bytes,missingSeries:last.get(x)?.missingSeries,missing:last.get(x)?.missing,extra:last.get(x)?.extra,key:last.get(x)?.key,series:current?.entry===x ? live.series||last.get(x)?.series : last.get(x)?.series})),
      history:history.map(({ref,...row})=>({...row,retry:!!ref&&find(row.study)?.ref===ref}))};
  }
  return {monitor,full,enqueue,observed,command,finish,disable,
    clear(){
      disable(); pending=[]; paused=false; hold(false);
    },
    active:()=>current?.entry,
    state:()=>({automatic,paused,waiting:pending.length,queued:pending.map(x=>x.entry.id)}),
    snapshot:()=>({paused,pending:pending.map(item),active:current&&item(current),
      collecting:[...timers.keys()]}),
    async restore(){
      const saved=await storage.local.get(['pacsRecords','keepRecords','backgroundDownloads']);
      automatic=saved.backgroundDownloads===true;
      keep=saved.keepRecords===true;
      if(keep&&Array.isArray(saved.pacsRecords))history=saved.pacsRecords.slice(0,50);
    },
    resume(s){
      if(!s)return;
      paused=s.paused===true;hold(paused);
      const work=[s.active,...(s.pending||[])].filter(Boolean);
      if(automatic)for(const study of s.collecting||[]){
        const entry=find(study);
        if(entry&&!work.some(t=>t.study===study&&t.automatic))
          work.push({study,count:entry.urls.size,automatic:true});
      }
      for(const t of work){
        if(t.automatic&&pending.some(p=>p.entry.id===t.study&&p.automatic))continue;
        if(t.fullId&&pending.some(p=>p.entry.id===t.study&&p.fullId===t.fullId))continue;
        const entry=find(t.study);
        if(entry&&(t.fullId?entry.listId===t.fullId:t.count<=entry.urls.size)&&(!t.automatic||automatic))pending.push({...t,entry});
      }
      if(s.active||s.recovered){
        paused=true;hold(true);
        notify('Interrupted transfers restored. Review Downloads and choose Resume.');
      }
      if(pending.length)schedule(()=>{pump();persist()});
    }
  };
}

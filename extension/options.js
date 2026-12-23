const el=id=>document.getElementById(id);
const viewer=el('viewer'),server=el('server'),save=el('save'),status=el('status');
let sites=[],current='';
function origin(raw){
  if(!/^https?:\/\/[^/\\?#\s]+/i.test(raw.trim()) || raw.includes('\\')) throw Error();
  const url=new URL(raw.trim());
  if(url.username||url.password||url.port==='0') throw Error();
  if(url.protocol==='http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw Error();
  return url.origin;
}
function fill(){
  const v=origin(viewer.value);
  viewer.value=v;
  const found=sites.find(x=>x.viewer===v);
  if(current!==v) server.value=found?.server || '';
  current=v;
  save.textContent=found?'Update site':'Add site';
}
viewer.onchange=()=>{try{fill()}catch{current='';server.value=''}};
viewer.oninput=()=>{try{if(origin(viewer.value)!==current) server.value=''}catch{server.value=''}};
server.onchange=()=>{try{server.value=origin(server.value)}catch{}};
function patterns(rows) {
  return new Set(rows.flatMap(({viewer,server})=>[viewer,server]).map(raw=>{
    const u=new URL(raw);
    return u.protocol+'//'+u.hostname+'/*';
  }));
}
async function request(command,v,s){
  status.textContent='';
  try {
    const result=await chrome.runtime.sendMessage({type:'SITES',command,viewer:v,server:s});
    if(!Array.isArray(result?.sites)){
      status.textContent=result?.error||'Check the native host connection and reload this page.';return;
    }
    const previous=patterns(sites);
    sites=result.sites;
    const required=patterns(sites);
    const unused=[...previous].filter(p=>!required.has(p));
    if(unused.length) await chrome.permissions.remove({origins:unused});
    const list=el('list');
    list.textContent=sites.length?'':'No sites saved. Approve a viewer before capture.';
    for(const site of sites){
      const row=document.createElement('article');
      for(const text of ['Viewer · '+site.viewer,'DICOM · '+site.server]){
        const line=document.createElement('div');line.textContent=text;row.append(line);
      }
      const edit=document.createElement('button'),remove=document.createElement('button');
      edit.textContent='Edit';remove.textContent='Remove';
      edit.onclick=()=>{current='';viewer.value=site.viewer;fill();viewer.focus()};
      remove.onclick=()=>{if(confirm('Remove '+site.viewer+'?')) request('remove_site',site.viewer)};
      row.append(edit,remove);list.append(row);
    }
    if(command!=='get_sites'){
      current='';viewer.value=server.value='';save.textContent='Add site';
      status.textContent=command==='save_site'?'Site saved. Return to the viewer and start a new capture.':'Site removed.';
    }
  } catch {status.textContent='Reload the extension and check the native host connection.'}
}
save.onclick=async()=>{
  try{
    fill();
    const v=current,s=server.value.trim()?origin(server.value):v;
    server.value=s;
    if(confirm('Approve these addresses?\nViewer: '+v+'\nDICOM: '+s))
    {
      const origins=[...patterns([{viewer:v,server:s}])];
      if(!await chrome.permissions.request({origins})){
        status.textContent='Site access was declined. No changes saved.'; return;
      }
      await request('save_site',v,s);
    }
  }catch{status.textContent='Use HTTPS without credentials. HTTP is limited to loopback.'}
};
await request('get_sites');
const {candidate}=await chrome.storage.session.get('candidate');
await chrome.storage.session.remove('candidate');
if(candidate){viewer.value=candidate;fill()}

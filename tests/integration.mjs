// Exercise the shipped service worker and Python host. Mock Chrome, never the DICOM response.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {normalize,plan} from '../extension/study.js';

const study='2.25.90001',series='2.25.90002';
const fields=i=>({StudyInstanceUID:study,SeriesInstanceUID:series,SOPInstanceUID:'2.25.'+(91000+i)});
const path=i=>'/wado?requestType=WADO&studyUID='+study+'&seriesUID='+series+'&objectUID='+fields(i).SOPInstanceUID+'&contentType=application/dicom';
test('inventory checks',()=>{
  assert.throws(()=>normalize([fields(1),fields(1)]));
  assert.throws(()=>normalize([fields(1),{...fields(2),StudyInstanceUID:'2.25.40'}]));
  const server='https://viewer.example.org';
  const list=normalize([fields(1),fields(2)]);
  assert.equal(plan({server,study,urls:[server+path(1)]},list).urls.length,2);
  assert.throws(()=>plan({server,study,urls:[server+path(3)]},list));
});

test('approved capture → native frames → loopback → DICOM validation → resume', {timeout:25000},async t=>{
  const temp=mkdtempSync(join(tmpdir(),'pacs-test-'));
  const env={...process.env,HOME:temp,USERPROFILE:temp,LOCALAPPDATA:temp};
  const py=process.env.PYTHON||'python';
  const demo=spawn(py,['-u','-c',`from demo import Demo, ThreadingHTTPServer
s=ThreadingHTTPServer(("127.0.0.1",0),Demo)
print(s.server_port)
s.serve_forever()`],{env,stdio:['ignore','pipe','inherit']});
  const host=spawn(py,['-m','download_engine.native_host'],{env,stdio:['pipe','pipe','inherit']});
  t.after(async()=>{
    host.stdin.end();demo.kill();
    if(host.exitCode===null)await once(host,'exit');
    rmSync(temp,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+String((await once(demo.stdout,'data'))[0]).trim();
  const event=()=>({addListener(fn){this.fn=fn}});
  const port={onMessage:event(),onDisconnect:event(),postMessage(msg){
    const payload=Buffer.from(JSON.stringify(msg)),len=Buffer.alloc(4);
    len.writeUInt32LE(payload.length);
    host.stdin.write(Buffer.concat([len,payload]));
  }};
  let pending=Buffer.alloc(0);
  host.stdout.on('data',data=>{
    pending=Buffer.concat([pending,data]);
    while(pending.length>=4 && pending.length>=pending.readUInt32LE(0)+4){
      const end=pending.readUInt32LE(0)+4;
      port.onMessage.fn(JSON.parse(pending.subarray(4,end)));
      pending=pending.subarray(end);
    }
  });
  const noop=async()=>{},store=()=>({get:async()=>({}),set:noop,remove:noop});
  let permitted=false;
  globalThis.chrome={
    permissions:{contains:async()=>permitted},
    runtime:{onMessage:event(),getURL:name=>name,connectNative:()=>port,sendMessage:noop},
    tabs:{onRemoved:event(),onActivated:event(),onUpdated:event(),query:async()=>[{id:7,url:origin+'/?studyUID='+study}]},
    windows:{onFocusChanged:event()},action:{setBadgeText:noop,setBadgeBackgroundColor:noop},
    storage:{session:store(),local:store()},
    debugger:{onDetach:event(),onEvent:event(),attach:noop,detach:noop,sendCommand:noop}
  };
  await import('../extension/background.js');
  const ask=(type,extra={},url='popup.html')=>new Promise(resolve=>
    chrome.runtime.onMessage.fn({type,...extra},{url},resolve));
  const state=async()=>(await ask('GET_STATUS')).status;
  assert.equal((await ask('START_CAPTURE')).success,false);
  const site={command:'save_site',viewer:origin,server:origin};
  assert.equal((await ask('SITES',site)).success,false);
  assert.equal((await ask('SITES',site,'options.html')).sites.length,1);
  assert.equal((await ask('START_CAPTURE')).success,false);
  permitted=true;
  assert.equal((await ask('START_CAPTURE')).success,true);
  const observe=url=>chrome.debugger.onEvent.fn({tabId:7},'Network.requestWillBeSent',{request:{url,method:'GET'}});
  for(const i of [1,2,3,3])observe(origin+path(i));
  observe(origin+path(4)+'&token=example');
  observe('https://viewer.example.org'+path(4));
  observe(origin+path(4).replace(study,'2.25.404'));
  const current=await state();
  assert.equal(current.urlCount,3);
  assert.equal(current.automatic,false);
  await ask('STOP_CAPTURE');
  for(const expected of [3,0]){
    assert.equal((await ask('DOWNLOAD_DICOM',{study:current.study})).success,true);
    let result;
    for(let i=0;i<100;i++){
      await delay(70);
      result=(await state()).download;
      if(!result.busy)break;
    }
    assert.equal(result.status,'completed',JSON.stringify(result));
    assert.equal(result.success,expected);
    assert.equal(result.skipped,3-expected);
    assert.equal(result.desktop_count,3);
  }
  assert.equal(readdirSync(temp,{recursive:true}).filter(s=>s.endsWith('.dcm')).length,3);
});

/**
 * PACS Capture - Background Service Worker (MV3)
 * Handles debugger attachment, CDP Network events, and capture state management
 */

import {savePending,recover} from './recovery.js';
let remember=false,recoveryNote='';
import {listSource,plan} from './study.js';
import {createQueue} from './queue.js';
import {createDownloads} from './downloads.js';

// Capture state persisted in session storage
const CAPTURE_STATE_KEY = 'pacs_capture_state';

// Empty default - user must configure via options page
const DEFAULT_ALLOWED_ORIGINS = [];

// In-memory capture session
let captureSession = {
  isActive: false,
  tabId: null,
  debuggerAttached: false,
  capturedUrls: new Set(),
  startTime: null,
  targetOrigin: null,
  allowedOrigins: DEFAULT_ALLOWED_ORIGINS,
  // Diagnostic counters
  diagnostics: {
    totalNetworkEvents: 0,
    requestWillBeSentEvents: 0,
    matchingTabRequests: 0,
    allowedOriginRequests: 0,
    wadoMatches: 0,
    jpegExclusions: 0,
    uniqueCaptured: 0,
    networkEnableCompleted: false,
    networkEnableError: null,
    attachError: null,
    lastEventTimestamp: null,
    // Rejected WADO origins: Map<origin, count>
    rejectedOrigins: {},
    // Effective allowlist at capture start
    effectiveAllowlist: []
  }
};

// Initialization promise to ensure state is restored before handling messages

// Native Messaging Host State
const NATIVE_HOST_NAME = 'org.pacscapture.community';
let nativePort = null;
let nativeHostStatus = 'disconnected'; // \'disconnected\' | \'connecting\' | \'connected\' | \'error\'
let nativeHostError = null;
let nativeHostVersion = null;
let pendingRequests = new Map();
let nextRequestId = 0;
const HANDSHAKE_TIMEOUT_MS = 5000;

function connectNativeHost() {
  if (nativePort) {
    return nativePort;
  }
  nativeHostStatus = 'connecting';
  nativeHostError = null;
  notifyPopupUpdate();

  try {
    nativePort = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    if (chrome.runtime.lastError) {
      throw new Error(chrome.runtime.lastError.message);
    }
    nativePort.onMessage.addListener((message) => {
      handleNativeMessage(message);
    });
    nativePort.onDisconnect.addListener(() => {
      const lastError = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Native host disconnected unexpectedly';
      nativePort = null;
      nativeHostStatus = 'error';
      nativeHostError = lastError;
      for (const [id, req] of pendingRequests.entries()) {
        clearTimeout(req.timeoutTimer);
        req.reject(new Error(lastError));
      }
      pendingRequests.clear();
      notifyPopupUpdate();
    });
    return nativePort;
  } catch (error) {
    nativePort = null;
    nativeHostStatus = 'error';
    nativeHostError = error.message;
    notifyPopupUpdate();
    throw error;
  }
}

function disconnectNativeHost() {
  if (nativePort) {
    nativePort.disconnect();
    nativePort = null;
  }
  nativeHostStatus = 'disconnected';
  nativeHostError = null;
  nativeHostVersion = null;
  for (const [id, req] of pendingRequests.entries()) {
    clearTimeout(req.timeoutTimer);
    req.reject(new Error('Manually disconnected'));
  }
  pendingRequests.clear();
  notifyPopupUpdate();
}

function sendNativeMessage(msg) {
  return new Promise((resolve, reject) => {
    try {
      const port = connectNativeHost();
      const id = ++nextRequestId;
      const payload = { id, ...msg };
      const timeoutTimer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error('Native host request timeout'));
      }, HANDSHAKE_TIMEOUT_MS);
      pendingRequests.set(id, { resolve, reject, timeoutTimer });
      try {
        port.postMessage(payload);
      } catch (err) {
        clearTimeout(timeoutTimer);
        pendingRequests.delete(id);
        reject(err);
      }
    } catch (error) {
      reject(error);
    }
  });
}

function handleNativeMessage(message) {
  const id = message.id;
  if (id !== undefined && pendingRequests.has(id)) {
    const req = pendingRequests.get(id);
    clearTimeout(req.timeoutTimer);
    pendingRequests.delete(id);
    if (message.error) {
      req.reject(new Error(message.error));
    } else {
      req.resolve(message);
    }
  }
}

async function testNativeHandshake() {
  try {
    const verRes = await sendNativeMessage({ command: 'get_version' });
    if (verRes && verRes.version) {
      nativeHostVersion = verRes.version;
    } else {
      throw new Error('get_version failed or no version in response');
    }
    const pingRes = await sendNativeMessage({ command: 'ping' });
    if (pingRes && pingRes.status === 'pong') {
      nativeHostStatus = 'connected';
      nativeHostError = null;
      notifyPopupUpdate();
      return true;  // handshake succeeded
    } else {
      throw new Error('Invalid pong response');
    }
  } catch (error) {
    nativeHostStatus = 'error';
    nativeHostError = error.message;
    notifyPopupUpdate();
    return false;  // handshake failed
  }
}

function getNativeHostStatus() {
  return {
    status: nativeHostStatus,
    error: nativeHostError,
    version: nativeHostVersion
  };
}

const downloads = createDownloads({
  connect: testNativeHandshake,
  disconnect: disconnectNativeHost,
  origins: async()=>{
    const entry=transfers.active();
    const allowed=await getAllowedOrigins(entry.viewer);
    return allowed.at(-1)===entry.server?[entry.server]:[];
  },
  send: msg => nativePort ? sendNativeMessage(msg) : Promise.reject(Error('connection')),
  changed(job) {
    const text = job.busy ? '...' : ({
      completed: 'OK', partial: '!', failed: '!', expired: '!', cancelled: 'Stop'
    }[job.status] || '');
    chrome.action.setBadgeBackgroundColor({color: text === '!' ? '#b23a39' : '#087560'}).catch(() => {});
    chrome.action.setBadgeText({text}).catch(() => {});
    if(!job.busy && job.status!=='idle')transfers.finish(job);
    notifyPopupUpdate();
  }
});
let snapshotCount=0,auto=false, warning='', jobStudy=null, nextStudy=1;
const studies=new Map();
let selected=null;
const transfers=createQueue({
  hold:value=>downloads.hold(value),progress:downloads.status,
  entries:studies,storage:chrome.storage, schedule:serial,persist:persistCaptureState,
  start(entry,urls,options){
    jobStudy=entry.id;snapshotCount=options?.incremental?entry.urls.size:urls.length;
    downloads.start(urls,{...options,viewer:entry.viewer});
  },
  notify(note){if(note)warning=note;notifyPopupUpdate()}
});
function uid(params,names){
  const values=names.flatMap(name=>params.getAll(name));
  return values.length===1 && values[0].length<=64 && /^[0-9]+(?:\.[0-9]+)+$/.test(values[0]) ? values[0] : '';
}
function viewerInfo(raw){
  try{
    const u=new URL(raw);
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return null;
    return {origin:u.origin,study:uid(u.searchParams,['suid','studyUID','StudyInstanceUID'])};
  }catch{return null}
}
function choose(entry){
  selected=entry;
  captureSession.capturedUrls=entry?.urls??new Set();
  captureSession.diagnostics.uniqueCaptured=captureSession.capturedUrls.size;
  if(entry){
    captureSession.targetOrigin=entry.viewer;
    captureSession.allowedOrigins=[...new Set([entry.viewer,entry.server])];
    captureSession.startTime=entry.time;
  }
}
function studyFor(study){
  const viewer=captureSession.targetOrigin,server=captureSession.allowedOrigins.at(-1);
  const key=JSON.stringify([viewer,server,study]);
  if(!studies.has(key)){
    for(const [k,x] of studies)if(!x.urls.size && x!==selected)studies.delete(k);
    if(studies.size>=64){
      warning='Study limit reached. Stop and clear saved captures.';
      notifyPopupUpdate();return null;
    }
    studies.set(key,{key,viewer,server,study,ref:crypto.randomUUID(),id:nextStudy++,time:Date.now(),urls:new Set()});
  }
  return studies.get(key);
}
function collect(url){
  const parsed=new URL(url), params=parsed.searchParams;
  if(parsed.hash || !/^\/(?:[a-zA-Z0-9_.-]+\/)*wado\/?$/i.test(parsed.pathname) ||
     [...params].length!==5 || params.get('contentType')!=='application/dicom' ||
     !uid(params,['seriesUID']) || !uid(params,['objectUID'])) return;
  const study=uid(params,['studyUID']);
  if(!study || params.getAll('requestType').length!==1 || params.get('requestType')!=='WADO')return;
  if(selected && selected.study!==study){
    captureSession.diagnostics.ignoredStudy=(captureSession.diagnostics.ignoredStudy||0)+1;
    scheduleCaptureUpdate();return;
  }
  if(!selected)choose(studyFor(study));
  if(!selected||selected.urls.has(url))return;
  if(url.length>16384||selected.urls.size>=20000){
    warning='Capture limit reached. Download and clear before continuing.';
    notifyPopupUpdate();return;
  }
  selected.urls.add(url);
  transfers.observed(selected,url);
  captureSession.diagnostics.uniqueCaptured=selected.urls.size;
  scheduleCaptureUpdate();
}
function summary(){
  return {...transfers.state(),auto,warning,snapshotCount,study:selected?.id,jobStudy,studies:[...studies.values()]
    .filter(x=>x.urls.size||x===selected).map(x=>({id:x.id,count:x.urls.size}))};
}
async function setAuto(value){
  await chrome.storage.local.set({autoCapture:value});
  auto=value;
  warning='';
  if(captureSession.isActive)await stopCapture();
  if(auto){
    await follow();
  }
  else await persistCaptureState();
  notifyPopupUpdate();
}
async function follow(){
  if(!auto)return;
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  const info=viewerInfo(tab?.url);
  if(!info?.study&&!captureSession.isActive&&!selected&&!warning)return;
  if(captureSession.isActive){
    if(tab?.id===captureSession.tabId && info?.origin===captureSession.targetOrigin && info?.study && selected?.study===info.study)return;
    if(tab?.id===captureSession.tabId && info?.origin===captureSession.targetOrigin && info.study){
      const entry=studyFor(info.study);
      if(entry){
        choose(entry);await persistCaptureState();notifyPopupUpdate();return;
      }
    }
    await stopCapture();
  }
  choose(null);
  captureSession.targetOrigin=null;
  warning='';
  if(info?.study){
    try{await startCapture(tab)}
    catch{warning='Auto Capture paused. Check Manage sites and the native connection.'}
  }
  await persistCaptureState();
  notifyPopupUpdate();
}
let queue=Promise.resolve();
function serial(action){
  const result=queue.then(()=>initializationPromise).then(action);
  queue=result.catch(()=>{});
  return result;
}
function changedTab(){
  serial(follow).catch(()=>{warning='Check the active viewer tab.';notifyPopupUpdate()});
}
chrome.tabs.onActivated.addListener(changedTab);
chrome.windows.onFocusChanged.addListener(id=>{if(id>=0)changedTab()});
chrome.tabs.onUpdated.addListener((id,change,tab)=>{
  if(tab.active && (change.url || change.status==='loading'))changedTab();
});

const initializationPromise = restoreCaptureState();
changedTab();

// Chrome resolves debugger commands through sendCommand itself. onEvent
// contains unsolicited events and must not be used for command replies.
async function sendCdpCommand(tabId, method) {
  await chrome.debugger.sendCommand({tabId}, method, {});
}

/**
 * Log diagnostic info to console - NEVER log full URLs, query strings, or patient data
 */
function logDiagnostic(message, data = {}) {
  console.log(`[PACS Capture] ${message}`, data);
}

/**
 * Attach debugger to tab and enable Network domain
 */
async function attachDebugger(tabId, targetOrigin) {
  try {
    logDiagnostic('Attaching debugger', { tabId });
    await chrome.debugger.attach({tabId: tabId}, '1.3');
    captureSession.debuggerAttached = true;
    captureSession.tabId = tabId;
    captureSession.targetOrigin = targetOrigin;
    captureSession.diagnostics.attachError = null;
    logDiagnostic('Debugger attached successfully', { tabId });

    // Register CDP listeners BEFORE enabling Network
    registerCdpListeners();
    logDiagnostic('CDP listeners registered');

    // Enable Network domain
    logDiagnostic('Enabling Network domain');
    try {
      await sendCdpCommand(tabId, 'Network.enable');
      captureSession.diagnostics.networkEnableCompleted = true;
      captureSession.diagnostics.networkEnableError = null;
      logDiagnostic('Network.enable completed successfully');
    } catch (error) {
      captureSession.diagnostics.networkEnableCompleted = false;
      captureSession.diagnostics.networkEnableError = error.message;
      logDiagnostic('Network.enable failed', {});
      throw error;
    }

    // Also enable Page domain to detect navigation
    logDiagnostic('Enabling Page domain');
    await sendCdpCommand(tabId, 'Page.enable');
    logDiagnostic('Page.enable completed');

    return true;
  } catch (error) {
    await detachDebugger();
    captureSession.diagnostics.attachError = error.message;
    logDiagnostic('attachDebugger failed', {});
    throw error;
  }
}

/**
 * Register CDP event listeners
 */
let listenersRegistered = false;
function registerCdpListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;
  chrome.debugger.onEvent.addListener(onCdpEvent);

  function onCdpEvent(source, method, params) {
    if (source.tabId !== captureSession.tabId || !captureSession.isActive || !captureSession.debuggerAttached) return;

    captureSession.diagnostics.totalNetworkEvents++;
    captureSession.diagnostics.lastEventTimestamp = Date.now();

    switch (method) {
      case 'Network.requestWillBeSent':
        captureSession.diagnostics.requestWillBeSentEvents++;
        handleRequestWillBeSent(params);
        break;
      case 'Page.frameNavigated':
        handleFrameNavigated(params);
        break;
    }
  }
}

/**
 * Handle Network.requestWillBeSent event
 */
function handleRequestWillBeSent(params) {
  if (!captureSession.isActive) return;

  const request = params.request;

  // Filter: only GET requests
  if (request.method !== 'GET') return;

  captureSession.diagnostics.matchingTabRequests++;

  const url = request.url;

  // Filter: must contain requestType=WADO
  if (!url.includes('requestType=WADO')) {
    if(selected && url.includes('/instances')){
      const match=listSource(url,selected);
      if(match){selected.listURL=match;scheduleCaptureUpdate()}
    }
    return;
  }

  captureSession.diagnostics.wadoMatches++;

  // Filter: exclude jpeg (case-insensitive)
  if (url.toLowerCase().includes('jpeg')) {
    captureSession.diagnostics.jpegExclusions++;
    return;
  }

  // Filter: must match allowed origin (exact match)
  if (!isUrlAllowed(url)) {
    // Track rejected WADO origin (origin only, no full URL)
    try {
      const urlObj = new URL(url);
      const origin = `${urlObj.protocol}//${urlObj.host}`;
      captureSession.diagnostics.rejectedOrigins[origin] = (captureSession.diagnostics.rejectedOrigins[origin] || 0) + 1;
    } catch {
      // Invalid URL, ignore
    }
    return;
  }

  captureSession.diagnostics.allowedOriginRequests++;

  collect(url);
}

/**
 * Check if URL matches allowed origins (exact origin match only)
 */
function isUrlAllowed(url) {
  try {
    const urlObj = new URL(url);
    const origin = `${urlObj.protocol}//${urlObj.host}`;

    // Exact origin match only - no subdomain matching
    return !urlObj.username && !urlObj.password && captureSession.allowedOrigins.at(-1)===origin;
  } catch {
    return false;
  }
}

/**
 * Handle frame navigation - stop capture on unexpected origin change
 */
function handleFrameNavigated(params) {
  if (!captureSession.isActive || !captureSession.tabId) return;

  // Only care about main frame navigation
  if (params.frame.parentId) return;

  const newUrl = params.frame.url;
  if (!newUrl || newUrl === 'about:blank') return;

  try {
    const newOrigin = new URL(newUrl).origin;
    const targetOrigin = captureSession.targetOrigin;

    if (newOrigin !== targetOrigin) {
      // Unexpected origin change - stop capture
      if(auto)changedTab();else void stopCapture();
    }else if(auto){
      changedTab();
    }else{
      const info=viewerInfo(newUrl);
      if(info?.study && info.study!==selected?.study){
        choose(studyFor(info.study));scheduleCaptureUpdate();
      }
    }
  } catch {
    // Invalid URL, ignore
  }
}

/**
 * Detach debugger
 */
async function detachDebugger() {
  if (captureSession.debuggerAttached && captureSession.tabId) {
    try {
      await chrome.debugger.detach({tabId: captureSession.tabId});
    } catch {
      // Ignore detachment errors
    }
    captureSession.debuggerAttached = false;
  }
}

/**
 * Start capture on current active tab
 */
async function startCapture(automaticTab=null) {
  if (captureSession.isActive) throw Error('Capture already running.');
  const tab=automaticTab || (await chrome.tabs.query({active:true,currentWindow:true}))[0];
  if(!tab)throw Error('Open the viewer first.');
  const tabUrl = tab.url || '';

  // Validate tab URL against allowed origins (exact match)
  const page = new URL(tabUrl);
  if (!['http:','https:'].includes(page.protocol) || page.username || page.password) throw Error('Open a PACS viewer first.');
  const tabOrigin = page.origin;
  const allowedOrigins = await getAllowedOrigins(tabOrigin);
  if (!allowedOrigins.length) throw Error('Open Manage sites to add this viewer.');

  const info=viewerInfo(tabUrl);
  if(automaticTab){
    const [active]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
    if(!auto||active?.id!==tab.id||active.url!==tabUrl){changedTab();return}
  }
  if(!downloads.status().busy) { jobStudy=null;downloads.reset(); }
  warning='';
  // Reset capture session
  captureSession = {
    isActive: true,
    tabId: tab.id,
    debuggerAttached: false,
    capturedUrls: new Set(),
    startTime: Date.now(),
    targetOrigin: tabOrigin,
    allowedOrigins,
    diagnostics: {
      totalNetworkEvents: 0,
      requestWillBeSentEvents: 0,
      matchingTabRequests: 0,
      allowedOriginRequests: 0,
      wadoMatches: 0,
      jpegExclusions: 0,
      uniqueCaptured: 0,
      networkEnableCompleted: false,
      networkEnableError: null,
      attachError: null,
      lastEventTimestamp: null,
      rejectedOrigins: {},
      effectiveAllowlist: [...allowedOrigins]
    }
  };

  choose(info.study?studyFor(info.study):null);
  if(info.study&&!selected){captureSession.isActive=false;throw Error(warning)}
  try {
    await attachDebugger(tab.id, captureSession.targetOrigin);
    persistCaptureState();
    notifyPopupUpdate();
    return { success: true, tabId: tab.id };
  } catch (error) {
    captureSession.isActive = false;
    throw error;
  }
}

/**
 * Stop capture
 */
async function stopCapture(reason = 'User stopped') {
  const wasActive = captureSession.isActive;

  captureSession.isActive = false;
  await detachDebugger();

  // Preserve captured URLs in session storage
  await persistCaptureState();

  notifyPopupUpdate();

  return { success: true, wasActive, urlCount: captureSession.capturedUrls.size, reason };
}

/**
 * Clear captured URLs (new session)
 */
async function clearCapture() {
  downloads.reset();
  transfers.clear();
  studies.clear(); choose(null);warning='';jobStudy=null;
  captureSession.startTime = null;
  captureSession.targetOrigin = null;
  await persistCaptureState();
  notifyPopupUpdate();
  return { success: true };
}

/**
 * Get capture status
 */
function getCaptureStatus() {
  return {
    isActive: captureSession.isActive,
    tabId: captureSession.tabId,
    ...summary(),
    monitor:transfers.monitor(selected),
    urlCount: captureSession.capturedUrls.size,
    startTime: captureSession.startTime,
    targetOrigin: captureSession.targetOrigin,
    debuggerAttached: captureSession.debuggerAttached,
    diagnostics: { ...captureSession.diagnostics },
    nativeHost: getNativeHostStatus(),
    usesHttp: selected?.server.startsWith("http:"),
    download: downloads.status()
  };
}

/**
 * Persist capture state to session storage
 */
let captureUpdateTimer;
function scheduleCaptureUpdate() {
  if (captureUpdateTimer !== undefined) return;
  captureUpdateTimer = setTimeout(() => {
    persistCaptureState();
    notifyPopupUpdate();
  }, 250);
}

async function persistCaptureState() {
  clearTimeout(captureUpdateTimer);
  captureUpdateTimer = undefined;
  const state = {
    isActive: captureSession.isActive,
    tabId: captureSession.tabId,
    transfers:transfers.snapshot(),key:selected?.key,studies:[...studies.values()].map(x=>({...x,urls:[...x.urls]})),
    startTime: captureSession.startTime,
    targetOrigin: captureSession.targetOrigin,
    allowedOrigins: captureSession.allowedOrigins
  };

  try {
    await chrome.storage.session.set({ [CAPTURE_STATE_KEY]: state });
  } catch (error) {
    warning='Session storage full. Download before closing Chrome or restarting.';
  }
  if(remember){
    try{
      const excluded=await savePending(state);
      if(excluded!==undefined)recoveryNote=excluded?'Some jobs require a new capture after restart. Only standard unsigned /wado URLs are supported.':'';
    }catch{recoveryNote='Could not save restart data. Keep Chrome open.'}
  }
}

/**
 * Restore capture state from session storage
 */
async function restoreCaptureState(){
  try{
    await transfers.restore();
    auto=(await chrome.storage.local.get('autoCapture')).autoCapture===true;

    remember=(await chrome.storage.local.get('resumeJobs')).resumeJobs===true;
    let state=(await chrome.storage.session.get(CAPTURE_STATE_KEY))[CAPTURE_STATE_KEY];
    if(!state&&remember){
      try{state=await recover()}catch{recoveryNote='Restart data unavailable. Reopen the study.'}
    }
    if(!state)return;
    if(state.transfers?.recovered)recoveryNote='Restored unfinished jobs. Review the queue before resuming.';
    for(const entry of state.studies||[]){
      studies.set(entry.key,{...entry,urls:new Set(entry.urls)});
      nextStudy=Math.max(nextStudy,entry.id+1);
    }
    choose(studies.get(state.key));
    transfers.resume(state.transfers);
    if(!auto && state.isActive){
      const tab=await chrome.tabs.get(state.tabId);
      const info=viewerInfo(tab.url);
      if(info && info.origin===state.targetOrigin && (!info.study||info.study===selected?.study)){
        const allowed=await getAllowedOrigins(info.origin);
        if(allowed.length && (!selected || allowed.at(-1)===selected.server)){
          captureSession.allowedOrigins=allowed;
          captureSession.isActive=true;
          captureSession.tabId=tab.id;
          await attachDebugger(tab.id,info.origin);
        }
      }
    }
  }catch{captureSession.isActive=false;warning='Check the viewer and restart capture.'}
}
async function getAllowedOrigins(viewer=captureSession.targetOrigin) {
  if(!viewer) return [];
  let {sites}=await sendNativeMessage({command:'get_sites'});
  if(!sites) throw Error('Check native host registration and reload the extension.');
  const site=sites.find(s=>s.viewer===viewer);
  if(!site)return [];
  const origins=[...new Set([viewer,site.server])];
  const patterns=origins.map(raw=>{const u=new URL(raw);return u.protocol+'//'+u.hostname+'/*'});
  if(!await chrome.permissions.contains({origins:[...new Set(patterns)]}))return [];
  return origins;
}
function notifyPopupUpdate() {
  chrome.runtime.sendMessage({
    type: 'CAPTURE_UPDATE',
    status: getCaptureStatus()
  }).catch(() => {
    // Popup not open, ignore
  });
}

/**
 * Handle debugger detachment - source is Debuggee object {tabId}
 */
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === captureSession.tabId && captureSession.debuggerAttached) {
    if(captureSession.isActive && reason==='canceled_by_user' && auto){auto=false;chrome.storage.local.set({autoCapture:false})}
    captureSession.debuggerAttached = false;
    captureSession.isActive = false;
    persistCaptureState();
    notifyPopupUpdate();
  }
});

/**
 * Handle tab removal
 */
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === captureSession.tabId && captureSession.isActive) {
    captureSession.isActive = false;
    captureSession.debuggerAttached = false;
    persistCaptureState();
    notifyPopupUpdate();
  }
});

/**
 * Message handler from popup/options
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const asyncHandlers = {
    'TRANSFERS':async()=>{
      if(sender.url!==chrome.runtime.getURL('history.html')&&sender.url!==chrome.runtime.getURL('popup.html')&&sender.url!==chrome.runtime.getURL('panel.html'))
        return sendResponse({success:false});
      if(['source','preview','full'].includes(message.action)){
        if(sender.url!==chrome.runtime.getURL('history.html'))return sendResponse({success:false});
        const entry=[...studies.values()].find(x=>x.id===message.study&&x.ref===message.ref);
        if(!entry||!entry.urls.size)return sendResponse({error:'Capture unavailable. Reopen the study.'});
        const allowed=await getAllowedOrigins(entry.viewer);
        if(allowed.at(-1)!==entry.server)return sendResponse({error:'Site approval changed. Capture again.'});
        if(message.action==='source'){
          const url=listSource(entry.listURL,entry);
          return sendResponse(url?{success:true,url}:{error:'No matching viewer list. Import an authorised export.'});
        }
        try{
          const batch=plan(entry,message.list);
          if(message.action==='preview')return sendResponse({success:true,count:batch.urls.length,
            series:batch.series,observed:batch.observed});
          if(!transfers.full(entry,message.list))return sendResponse({error:'A list for this study is active or queued.'});
          return sendResponse({success:true});
        }catch(err){
          return sendResponse({error:err.message==='capture_too_large'?'Transfer exceeds the 32 MB request limit.':err.message});
        }
      }
      if(message.action==='remember'){
        if(sender.url!==chrome.runtime.getURL('history.html'))return sendResponse({success:false});
        remember=message.enabled===true;
        await chrome.storage.local.set({resumeJobs:remember});
        if(!remember){await savePending(null);recoveryNote=''}
        await persistCaptureState();
        message={...message,action:'list'};
      }
      if(message.action==='pause'&&!message.enabled&&recoveryNote.startsWith('Restored'))recoveryNote='';
      sendResponse({...await transfers.command(message),remember,recoveryNote});
    },
    'AUTO': async()=>{
      await setAuto(message.enabled===true);sendResponse({success:true});
    },
    'SELECT':async()=>{
      const entry=[...studies.values()].find(x=>x.id===message.study);
      if(!entry||auto||captureSession.isActive||downloads.status().busy)return sendResponse({success:false});
      choose(entry);downloads.reset();jobStudy=null;await persistCaptureState();notifyPopupUpdate();
      sendResponse({success:true});
    },
    'DOWNLOAD_DICOM': async () => {
      if(!selected?.urls.size || selected.id!==message.study)
        return sendResponse({success:false,error:'Study changed. Check the selected study.'});
      if(auto){
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        const info=viewerInfo(tab?.url);
        if(!captureSession.isActive||tab?.id!==captureSession.tabId||info?.origin!==selected.viewer||info?.study!==selected.study)
          return sendResponse({success:false,error:'Return to the study tab first.'});
      }
      if(!selected || selected.id!==message.study)return sendResponse({success:false,error:'Study changed.'});
      sendResponse({success:transfers.enqueue(selected)});
    },
    'CANCEL_DOWNLOAD': async () => {
      sendResponse({success: downloads.cancel()});
    },
    'START_CAPTURE': async () => {
      await initializationPromise;
      try {
        if(auto)throw Error('Turn off Auto Capture to use manual mode.');
        const result = await startCapture();
        sendResponse({ success: true, ...result });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    },
    'STOP_CAPTURE': async () => {
      await initializationPromise;
      try {
        if(auto){auto=false;await chrome.storage.local.set({autoCapture:false})}
        const result = await stopCapture();
        sendResponse({ success: true, ...result });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    },
    'CLEAR_CAPTURE': async () => {
      try {
        const result = await clearCapture();
        sendResponse({ success: true, ...result });
      } catch (error) {
        sendResponse({ success: false, error: error.message });
      }
    },
    'GET_STATUS': async () => {
      await initializationPromise;
      sendResponse({ success: true, status: getCaptureStatus() });
    },
    'SITES': async () => {
      if(sender.url!==chrome.runtime.getURL('options.html')) return sendResponse({success:false});
      const {command,viewer,server}=message;
      if(!['get_sites','save_site','remove_site'].includes(command)) return sendResponse({success:false});
      if(command!=='get_sites' && (captureSession.isActive || downloads.status().busy))
        return sendResponse({error:'Stop capture and finish downloads first.'});
      const {sites}=await sendNativeMessage({command,viewer,server});
      sendResponse({sites});
    },
    'CONFIRM_NEW_SESSION': async () => {
      sendResponse({ success: true });
    },
    'CONNECT_NATIVE': async () => {
      try {
        connectNativeHost();
        await testNativeHandshake();
        sendResponse({ success: true, nativeStatus: getNativeHostStatus() });
      } catch (error) {
        sendResponse({ success: false, error: error.message, nativeStatus: getNativeHostStatus() });
      }
    },
    'DISCONNECT_NATIVE': async () => {
      disconnectNativeHost();
      sendResponse({ success: true, nativeStatus: getNativeHostStatus() });
    },
    'GET_NATIVE_STATUS': async () => {
      sendResponse({ success: true, nativeStatus: getNativeHostStatus() });
    },
    'TEST_NATIVE_CONNECTION': async () => {
      try {
        if (!nativePort) {
          connectNativeHost();
        }
        const handshakeSuccess = await testNativeHandshake();
        if (handshakeSuccess) {
          sendResponse({ success: true, nativeStatus: getNativeHostStatus() });
        } else {
          sendResponse({ success: false, error: 'Handshake failed: invalid pong or version', nativeStatus: getNativeHostStatus() });
        }
      } catch (error) {
        sendResponse({ success: false, error: error.message, nativeStatus: getNativeHostStatus() });
      }
    },

  };

  if (Object.hasOwn(asyncHandlers, message.type)) {
    serial(() => {
      if ((downloads.status().busy && ['CLEAR_CAPTURE', 'DISCONNECT_NATIVE',
          'SET_ALLOWED_ORIGINS'].includes(message.type)) ||
          (message.type === 'CLEAR_CAPTURE' && captureSession.isActive)) {
        return sendResponse({success: false, error: 'Finish the current operation first.'});
      }
      return asyncHandlers[message.type]();
    }).catch(() => sendResponse({success: false, error: 'Operation failed.'}));
    return true;
  }
});

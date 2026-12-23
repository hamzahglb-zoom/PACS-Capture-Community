/** PACS Capture - Popup UI Logic **/

// Native status elements
const nativeStatusDot = document.getElementById('nativeStatusDot');
const nativeStatusText = document.getElementById('nativeStatusText');
const nativeVersionInfo = document.getElementById('nativeVersionInfo');
const btnTestNative = document.getElementById('btnTestNative');

function updateNativeUI(nativeHost) {
  if (!nativeHost) return;
  const { status, error, version } = nativeHost;
  if (status === 'connected') {
    nativeStatusDot.className = 'dot active';
    nativeStatusText.textContent = 'Connected';
    nativeVersionInfo.textContent = 'Protocol version: ' + version;
  } else if (status === 'connecting') {
    nativeStatusDot.className = 'dot warning';
    nativeStatusText.textContent = 'Connecting';
    nativeVersionInfo.textContent = 'Connecting to native host...';
  } else if (status === 'error') {
    nativeStatusDot.className = 'dot error';
    nativeStatusText.textContent = 'Error';
    nativeVersionInfo.textContent = 'Error: ' + (error || 'unknown');
  } else {
    nativeStatusDot.className = 'dot';
    nativeStatusText.textContent = 'Disconnected';
    nativeVersionInfo.textContent = 'Host disconnected';
  }
}

async function handleTestNative() {
  btnTestNative.disabled = true;
  btnTestNative.textContent = 'Testing...';
  try {
    const result = await sendMessage('TEST_NATIVE_CONNECTION');
    if (result.nativeStatus) updateNativeUI(result.nativeStatus);
    showToast(result.success ? 'Native connection verified' : 'Check the native launcher.', result.success ? 'success' : 'error');
  } finally {
    btnTestNative.disabled = false;
    btnTestNative.textContent = 'Test connection';
  }
}

/** Remaining popup.js code follows **/

// DOM elements
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const urlCount = document.getElementById('urlCount');
const originInfo = document.getElementById('originInfo');
const btnStart = document.getElementById('btnStart');
const btnStop = document.getElementById('btnStop');
const btnClear = document.getElementById('btnClear');
const optionsLink = document.getElementById('optionsLink');
const toastContainer = document.getElementById('toastContainer');
const diagnosticsSection = document.getElementById('diagnosticsSection');
const showDiagnosticsCheckbox = document.getElementById('showDiagnostics');

// Diagnostic display elements
const diagElements = {
  totalNet: document.getElementById('diagTotalNet'),
  reqWillBeSent: document.getElementById('diagReqWillBeSent'),
  matchingTab: document.getElementById('diagMatchingTab'),
  allowedOrigin: document.getElementById('diagAllowedOrigin'),
  wadoMatches: document.getElementById('diagWadoMatches'),
  jpegExcl: document.getElementById('diagJpegExcl'),
  uniqueCaptured: document.getElementById('diagUniqueCaptured'),
  netEnable: document.getElementById('diagNetEnable'),
  attachErr: document.getElementById('diagAttachErr')
};

const diagRejectedOriginsContent = document.getElementById('diagRejectedOriginsContent');
const diagRejectedOrigins = document.getElementById('diagRejectedOrigins');
const diagEffectiveAllowlistContent = document.getElementById('diagEffectiveAllowlistContent');
const diagEffectiveAllowlist = document.getElementById('diagEffectiveAllowlist');

// State
let currentStatus = null;
let isConfirmingNewSession = false;

/**
 * Show toast notification
 */
function showToast(message, type = 'info', duration = 4000) {
  const toast = document.createElement('div');
  toast.className = 'toast ' + type;
  toast.textContent = message;
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

/**
 * Update UI based on capture status
 */
function updateUI(status) {
  updateNativeUI(status.nativeHost);
  const previous = currentStatus?.download;
  currentStatus = status;
  renderDownload(status, previous);
  const { isActive, urlCount: count, targetOrigin, debuggerAttached, tabId, diagnostics } = status;

  byId('auto').checked=!!status.auto;
  byId('backgroundSave').checked=!!status.automatic;
  byId('history').textContent=status.waiting?'Downloads · '+status.waiting+' queued':'Downloads';
  {
    const m=status.monitor;
    byId('watchStudy').textContent=status.study?'Study '+status.study:'Waiting for a study';
    byId('images').textContent=(m?.images??status.urlCount??0).toLocaleString();
    byId('seriesCount').textContent=(m?.series||0).toLocaleString();
    byId('folderCount').textContent=m?.files?.toLocaleString()??'\u2014';
    byId('recentSeries').textContent=m?.latest?'Latest series '+m.latest:'Waiting for images';
    byId('recentImages').textContent=m?.latest?m.latestCount.toLocaleString()+(m.latestCount===1?' image':' images'):'';
  }
  const picker=byId('studies');
  const choices=status.studies||[];
  const signature=JSON.stringify([choices,status.study]);
  if(picker.dataset.items!==signature){
    picker.dataset.items=signature;
    picker.replaceChildren();
    if(!status.study)picker.add(new Option('Choose study',''));
    for(const x of choices)picker.add(new Option('Study '+x.id+' · '+x.count,x.id));
    picker.value=status.study||'';
  }
  picker.hidden=!choices.length||(choices.length===1&&!!status.study);
  byId('watchStudy').hidden=!picker.hidden;
  picker.disabled=!!(isActive||status.auto||status.download?.busy);
  const note=byId('captureNote');
  note.textContent=status.warning || (status.auto&&!isActive?'Waiting for a study link on an approved site.':isActive&&choices.length>1?'Stop capture to select an earlier study.':'');
  note.hidden=!note.textContent;
  // Status indicator
  if (isActive && debuggerAttached) {
    statusDot.className = 'dot active';
    statusText.textContent = 'Capturing';
  } else if (isActive && !debuggerAttached) {
    statusDot.className = 'dot warning';
    statusText.textContent = 'Reconnecting...';
  } else if (count > 0) {
    statusDot.className = 'dot';
    statusText.textContent = 'Stopped';
  } else {
    statusDot.className = 'dot';
    statusText.textContent = 'Idle';
  }

  // URL count
  urlCount.textContent = count.toLocaleString();

  // Origin info
  if (targetOrigin) {
    originInfo.textContent = 'Origin: ' + targetOrigin;
  } else {
    originInfo.textContent = 'No active capture';
  }

  // Buttons
  btnStart.disabled = isActive || status.auto;
  btnStop.disabled = !isActive;
  btnStop.hidden=!isActive;
  btnStart.hidden=!!(isActive||status.auto);
  btnClear.disabled = status.download?.busy || isActive || !choices.length;

  if (isConfirmingNewSession) {
    btnStart.textContent = 'Confirm New Session';
    btnStart.classList.add('btn-warning');
  } else {
    btnStart.textContent = 'Start capture';
    btnStart.classList.remove('btn-warning');
  }

  // Diagnostics display
  if (diagnostics && showDiagnosticsCheckbox?.checked) {
    diagnosticsSection.style.display = 'block';
    diagElements.totalNet.textContent = diagnostics.totalNetworkEvents ?? 0;
    diagElements.reqWillBeSent.textContent = diagnostics.requestWillBeSentEvents ?? 0;
    diagElements.matchingTab.textContent = diagnostics.matchingTabRequests ?? 0;
    diagElements.allowedOrigin.textContent = diagnostics.allowedOriginRequests ?? 0;
    diagElements.wadoMatches.textContent = diagnostics.wadoMatches ?? 0;
    diagElements.jpegExcl.textContent = diagnostics.jpegExclusions ?? 0;
    diagElements.uniqueCaptured.textContent = diagnostics.uniqueCaptured ?? 0;
    diagElements.netEnable.textContent = diagnostics.networkEnableCompleted ? 'OK' : (diagnostics.networkEnableError ? 'FAIL' : 'pending');
    diagElements.attachErr.textContent = diagnostics.attachError || '-';

    // Rejected WADO Origins
    if (diagnostics.rejectedOrigins && Object.keys(diagnostics.rejectedOrigins).length > 0) {
      diagRejectedOrigins.style.display = 'block';
      const entries = Object.entries(diagnostics.rejectedOrigins)
        .sort((a, b) => b[1] - a[1])
        .map(([origin, count]) => origin + ': ' + count)
        .join('\n');
      diagRejectedOriginsContent.textContent = entries;
    } else {
      diagRejectedOrigins.style.display = 'none';
    }

    // Effective Allowlist
    if (diagnostics.effectiveAllowlist && diagnostics.effectiveAllowlist.length > 0) {
      diagEffectiveAllowlist.style.display = 'block';
      diagEffectiveAllowlistContent.textContent = diagnostics.effectiveAllowlist.join('\n');
    } else {
      diagEffectiveAllowlist.style.display = 'none';
    }
  } else {
    diagnosticsSection.style.display = 'none';
    diagRejectedOrigins.style.display = 'none';
    diagEffectiveAllowlist.style.display = 'none';
  }
}

/**
 * Send message to background script
 */
function sendMessage(type, data = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...data }, (response) => {
      if (chrome.runtime.lastError) return resolve({success:false, error:'Reopen the extension.'});
      resolve(response || { success: false, error: 'No response' });
    });
  });
}

/**
 * Handle Start Capture
 */
async function handleStart() {
  if (isConfirmingNewSession) {
    // User confirmed - clear and start new
    isConfirmingNewSession = false;
    await sendMessage('CLEAR_CAPTURE');
    await startCapture();
    return;
  }

  const result = await sendMessage('START_CAPTURE');

  if (!result.success) {
    if (result.error === 'CAPTURE_EXISTS') {
      // Show confirmation for new session
      isConfirmingNewSession = true;
      updateUI(currentStatus);
      showToast('Existing capture exists. Click Start again to begin new session.', 'warning', 6000);
    } else {
      showToast(result.error || 'Failed to start capture', 'error');
    }
  } else {
    showToast('Capture started', 'success');
  }
}

/**
 * Start capture (internal)
 */
async function startCapture() {
  const result = await sendMessage('START_CAPTURE');
  if (!result.success) {
    showToast(result.error || 'Failed to start capture', 'error');
    isConfirmingNewSession = false;
    updateUI(await getStatus());
  }
}

/**
 * Handle Stop Capture
 */
async function handleStop() {
  const result = await sendMessage('STOP_CAPTURE');
  if (result.success) {
    showToast('Capture stopped (' + result.urlCount + ' URLs)', 'success');
  } else {
    showToast(result.error || 'Failed to stop capture', 'error');
  }
  updateUI(await getStatus());
}

/**
 * Handle Clear Session
 */
async function handleClear() {
  if (currentStatus?.isActive) {
    showToast('Stop capture first', 'warning');
    return;
  }

  if(!confirm('Clear all captured studies from this session? Downloaded files are kept.'))return;
  const result = await sendMessage('CLEAR_CAPTURE');
  if (result.success) {
    showToast('Session cleared', 'success');
    isConfirmingNewSession = false;
  } else {
    showToast(result.error || 'Failed to clear session', 'error');
  }
  updateUI(await getStatus());
}

/**
 * Get current status from background
 */
async function getStatus() {
  const result = await sendMessage('GET_STATUS');
  return result.success ? result.status : {
    isActive: false,
    urlCount: 0,
    targetOrigin: null,
    debuggerAttached: false,
    tabId: null
  };
}

/**
 * Listen for background updates
 */
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'CAPTURE_UPDATE') {
    updateUI(message.status);
  }
});

/**
 * Initialize popup
 */
// Test Connection button handler added for P04-B4
btnTestNative.addEventListener('click', async () => {
  await handleTestNative();
});

async function init() {
  // Load initial status
  const status = await getStatus();
  updateUI(status);

  byId('backgroundSave').onchange=async e=>{
    const enabled=e.target.checked;
    if(enabled&&!confirm('Save captured DICOM files automatically on approved sites as images arrive? Files may include patient details in storage. This stays on until disabled.')){
      e.target.checked=false;return;
    }
    const reply=await sendMessage('TRANSFERS',{action:'auto',enabled});
    if(!reply.success)showToast('Check background download settings.','error');
    updateUI(await getStatus());
  };
  byId('auto').onchange=async e=>{
    const reply=await sendMessage('AUTO',{enabled:e.target.checked});
    if(!reply.success)showToast('Could not change Auto Capture.','error');
    updateUI(await getStatus());
  };
  byId('studies').onchange=async e=>{
    await sendMessage('SELECT',{study:Number(e.target.value)});
    updateUI(await getStatus());
  };
  // Event listeners
  btnStart.addEventListener('click', handleStart);
  btnStop.addEventListener('click', handleStop);
  btnClear.addEventListener('click', handleClear);

  // Options link
  optionsLink.addEventListener('click', async (e) => {
    e.preventDefault();
    let candidate='';
    try {
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      const u=new URL(tab.url);
      if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password) candidate=u.origin;
    } catch {}
    await chrome.storage.session.set({candidate});
    chrome.runtime.openOptionsPage();
  });

  // Diagnostics toggle
  if (showDiagnosticsCheckbox) {
    showDiagnosticsCheckbox.addEventListener('change', () => {
      updateUI(currentStatus);
    });
  }
}


const byId = id => document.getElementById(id);
const download = byId('download');
const cancel = byId('cancel');
const labels = {
  idle: 'DICOM download', preparing: 'Checking capture', receiving: 'Sending requests',
  validating: 'Validating study', running: 'Downloading', cancelling: 'Cancelling',
  exporting: 'Saving to PACS Capture', completed: 'Batch saved', cancelled: 'Download cancelled', failed: 'Download failed',
  partial: 'Some files failed', expired: 'Transfer expired'
};
const advice = {
  desktop_unavailable: 'Check folder access, free space, existing DICOM files and other active downloads.',
  study_conflict: 'Patient or series details conflict. Check the study before retrying.',
  desktop_export_failed: 'Downloads are saved. Desktop copy incomplete. Check space and folder permissions, then retry.',
  origins_not_configured: 'Check the server in Manage sites.',
  origin: 'Check the DICOM origin and port in Manage sites.',
  invalid_capture: 'Check the native origin list and capture one study at a time.',
  missing_dependency: 'Check the Python download dependencies.',
  connection: 'Test the native connection before retrying.',
  interrupted: 'Connection interrupted. Check saved files before retrying.',
  busy: 'The host was busy. Check saved files before retrying.',
  invalid_count: 'Capture up to 20,000 requests at a time.',
  capture_too_large: 'Capture fewer series at a time.'
};
function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const n = Math.ceil(seconds);
  if (n < 60) return n + 's';
  if (n < 3600) return Math.floor(n / 60) + 'm ' + n % 60 + 's';
  return Math.floor(n / 3600) + 'h ' + Math.floor(n / 60) % 60 + 'm';
}

function renderDownload(status, previous) {
  const job = status.download || {status:'idle'};
  const live = !status.paused && job.status === 'running' && !job.stopping;
  byId('mb_s').textContent = live && Number.isFinite(job.mb_s) && job.mb_s > 0
    ? (job.mb_s < 0.1 ? '<0.1' : job.mb_s.toFixed(1)) + ' MB/s' : '—';
  byId('eta').textContent = live ? formatEta(job.eta) : '—';
  byId('adaptive').hidden = !live || !Number.isInteger(job.parallel_limit);
  if (live && Number.isInteger(job.parallel_limit)) {
    byId('parallelLimit').textContent = job.parallel_limit;
  }
  const busy = !!job.busy;
  const uploading = job.status === 'receiving';
  const total = uploading ? job.expected : job.total;
  const done = uploading ? job.received : (job.success || 0) + (job.skipped || 0) + (job.failed || 0);
  const percent = total ? Math.min(100, Math.floor(done * 100 / total)) : 0;
  const title = job.reason === 'desktop_export_failed' ? 'Desktop copy incomplete' :
    job.stopping ? 'Cancelling' : status.paused && busy ? 'Paused' : labels[job.status];
  const otherStudy=status.jobStudy && status.jobStudy!==status.study;
  const idle=job.status==='idle';
  byId('transfer').hidden=idle&&!status.paused;
  byId('batchLabel').textContent=(otherStudy?'Study '+status.jobStudy+' / ':'')+(busy?'Current batch':idle?'Downloads':'Latest batch');
  byId('jobTitle').textContent=idle&&status.paused?'Downloads paused':title;
  byId('jobTitle').hidden=job.status==='completed'&&!job.reason&&!status.paused;
  byId('performance').hidden=!live;
  byId('breakdown').hidden=idle||uploading||job.status==='delegated';
  byId('http').hidden=!status.usesHttp;
  byId('failed').classList.toggle('issue',!!job.failed);
  byId('pct').textContent = total ? percent + '%' : '';
  const meter = byId('meter');
  meter.hidden=job.status==='delegated'||idle||(!busy&&!total);
  if (busy && !total) meter.removeAttribute('value');
  else meter.value = percent;
  for (const key of ['success', 'skipped', 'failed']) byId(key).textContent = (job[key] || 0).toLocaleString();
  const problem = ['partial', 'failed', 'expired'].includes(job.status);
  let hint = status.isActive ? (status.urlCount?'Downloads the current study so far. Capture continues.':'Waiting for DICOM requests. Reload the viewer if needed.') :
    status.urlCount ? 'Saves to your local Studies folder.' : 'Start a capture to collect DICOM requests.';
  if (busy) hint = job.stopping ? 'Waiting for active requests to finish…' :
    total ? done.toLocaleString() + ' of ' + total.toLocaleString() + (uploading ? ' requests sent' : ' files processed') :
    'You can close this popup.';
  else if (problem) hint = advice[job.reason] || 'Check the connection and retry. Valid files are skipped.';
  else if (job.status === 'completed') hint = job.desktop_count ?
    job.desktop_count.toLocaleString() + ' DICOM files in your local Studies folder.' : 'Captured files saved. Check Downloads for details.';
  if (job.status === 'exporting') hint = 'Copying to your local Studies folder…';
  if (job.status === 'partial' && !job.reason) hint = 'Incomplete study. Retry to fetch missing files.';
  if (job.status === 'cancelled') hint = 'Incomplete study. Saved files are kept. Download again to resume.';
  if(job.status==='completed' && status.jobStudy===status.study && status.urlCount>status.snapshotCount)
    hint=status.automatic?'New images detected. Auto Download is on.':'New images captured. Download again to save them. Existing files are skipped.';
  if(job.status==='completed'&&!job.reason&&!otherStudy&&status.urlCount<=status.snapshotCount)hint='';
  if(idle)hint='';
  const hold=byId('hold');
  hold.hidden=!status.paused&&!busy&&!status.waiting&&!(status.automatic&&status.isActive);
  hold.textContent=status.paused?'Resume downloads':'Pause downloads';
  hold.onclick=async()=>{
    hold.disabled=true;
    try{await sendMessage('TRANSFERS',{action:'pause',enabled:!status.paused});updateUI(await getStatus())}
    finally{hold.disabled=false}
  };
  if(status.paused&&!idle&&!problem)hint=busy?'Active requests can finish.':'Downloads paused.';
  if(job.missingSeries)hint+=' '+job.missingSeries+' entire series missing.';
  byId('jobHint').textContent = hint;
  byId('jobHint').classList.toggle('issue', problem);
  const queued=status.queued?.includes(status.study);
  download.hidden=busy && (!status.urlCount || (status.jobStudy===status.study&&status.snapshotCount>=status.urlCount));
  if(!status.urlCount || (status.auto&&!status.isActive) ||
      (status.automatic && !problem && job.status!=='cancelled' && (busy||queued||
       (job.status==='completed' && !otherStudy && status.snapshotCount>=status.urlCount))))download.hidden=true;
  download.textContent=queued?'Queued':busy?'Queue study '+status.study:'Download DICOM';
  download.disabled = !!queued || !status.urlCount || (status.auto&&!status.isActive);
  cancel.hidden = !busy || job.status === 'exporting';
  cancel.disabled = !!job.stopping;
  if (previous?.busy && !busy && problem) showToast(title,'error');
}

async function jobAction(button, type) {
  button.disabled = true;
  const reply = await sendMessage(type,{study:currentStatus.study});
  if (!reply.success) showToast(reply.error || 'Check the current download status.', 'warning');
  updateUI(await getStatus());
}
download.addEventListener('click', () => jobAction(download, 'DOWNLOAD_DICOM'));
cancel.addEventListener('click', () => jobAction(cancel, 'CANCEL_DOWNLOAD'));
init();

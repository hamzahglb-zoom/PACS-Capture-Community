// The service worker owns the native port and job, independent of popup lifetime.
const active = new Set(['preparing', 'receiving', 'validating', 'running', 'cancelling', 'exporting']);
const terminal = new Set(['completed', 'cancelled', 'partial', 'failed', 'expired']);
const encoder = new TextEncoder();

export function splitCapture(urls, origins) {
  if (!urls.length || urls.length > 20000) throw Error('invalid_count');
  const chunks = [];
  let chunk = [], size = 0, total = 0;
  for (const url of urls) {
    const parsed = new URL(url);
    if (!origins.includes(parsed.origin) || !['http:', 'https:'].includes(parsed.protocol)
        || parsed.username || parsed.password) throw Error('origin');
    total += encoder.encode(url).length;
    if (url.length > 16384 || total > 32 * 1024 * 1024) throw Error('capture_too_large');
    // Count JSON escaping and commas, leaving room for the frame envelope.
    const bytes = encoder.encode(JSON.stringify(url)).length + 1;
    if (size + bytes > 768 * 1024) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(url);
    size += bytes;
  }
  chunks.push(chunk);
  return chunks;
}

export function createDownloads({send, connect, disconnect, origins, changed, pause = () =>
    new Promise(resolve => setTimeout(resolve, 900))}) {
  let state = {status: 'idle', busy: false};
  let cancel = false, held = false, runningId;
  const update = data => {
    if (data.status === 'exporting') cancel = false;
    const {status, total, received, expected, success, skipped, failed, reason} = data;
    const live = status === 'running' && !cancel;
    state = {status, total, received, expected, success, skipped, failed, reason,
      parallel_limit: live ? data.parallel_limit : null,
      mb_s: live ? data.mb_s : null, eta: live ? data.eta : null,
      missingSeries:data.missingSeries, missing:data.missing, extra:data.extra, folder_bytes:data.folder_bytes, series:data.series, folder_key:data.folder_key, desktop_count: data.desktop_count, busy: active.has(status), stopping: cancel && active.has(status)};
    changed(state);
  };

  async function run(urls, options) {
    let id;
    try {
      const chunks = splitCapture(urls, await origins());
      if (cancel) return update({status: 'cancelled'});
      if (!await connect()) throw Error('connection');
      const request = (command, data = {}) => send({command, job_id: id, ...data});
      const first = await send({command: 'begin_download', count: urls.length});
      id = first.job_id; runningId=id;
      if (!id || first.status !== 'receiving') throw Error('connection');
      update(first);
      let offset = 0;
      for (const chunk of chunks) {
        if (cancel) break;
        const ack = await request('append_download', {offset, urls: chunk});
        offset += chunk.length;
        if (ack.job_id !== id || ack.received !== offset) throw Error('invalid_offset');
        update(ack);
      }
      let next = cancel ? 'cancel_download' : 'start_download';
      let misses = 0;
      while (true) {
        let reply;
        try {
          reply = await request(next, next==='cancel_download'?{}:{paused:held,...(next==='start_download'?options:{})});
          misses = 0;
        } catch (e) {
          // A late start response never triggers a second start.
          if (e.message !== 'Native host request timeout' || ++misses > 2) throw e;
          next = 'get_download_status';
          continue;
        }
        if (reply.job_id !== id || (!active.has(reply.status) && !terminal.has(reply.status))
            || reply.status === 'receiving') throw Error('connection');
        update(reply);
        if (!state.busy) return;
        if (!cancel || reply.status === 'cancelling') await pause();
        next = cancel && reply.status !== 'cancelling' ? 'cancel_download' : 'get_download_status';
      }
    } catch (e) {
      const known = ['origin', 'capture_too_large', 'invalid_count', 'busy', 'connection'];
      const reason = known.includes(e.message) ? e.message : 'interrupted';
      // Closing this port asks the host to discard unfinished uploads or cancel work.
      if (id || e.message === 'Native host request timeout' || reason === 'busy') {
        disconnect();
      }
      update({...state, status: 'failed', reason});
    }
  }
  return {
    status: () => state,
    reset() { if (!state.busy) update({status: 'idle'}); },
    start(urls, options={}) {
      if (state.busy || !urls.length) return false;
      cancel = false;
      update({status: 'preparing', expected: urls.length});
      void run(urls,options);
      return true;
    },
    hold(value) {
      held=value;
      if (state.busy && runningId && ['running','validating'].includes(state.status))
        send({command:'get_download_status',job_id:runningId,paused:held}).catch(()=>{});
    },
    cancel() {
      if (!state.busy || state.status === 'exporting') return false;
      cancel = true;
      update(state);
      return true;
    }
  };
}

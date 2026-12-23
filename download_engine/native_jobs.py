"""One in-memory download per native port. Only the host loop writes frames."""
import secrets
import threading
import time
from pathlib import Path

from .exceptions import ValidationError


from .paths import ROOT
MAX_URLS = 20000
MAX_BYTES = 32 * 1024 * 1024
UPLOAD_IDLE = 300
BYTES_PER_MB = 1024 * 1024
STALL_SECONDS = 30
COMMANDS = {"begin_download", "append_download", "start_download",
            "get_download_status", "cancel_download"}


class NativeJobs:
    def __init__(self, root=ROOT, *, desktop=None):
        self.root = root
        self.previous = None
        self.desktop = desktop
        self.lock = threading.Lock()
        self.job = {}
        self.urls = []
        self.worker = None
        self.stop = threading.Event()
        self.hold = threading.Event()
        self.paused_at = None
        self.series = {}

    def _begin(self, count):
        if type(count) is not int or not 1 <= count <= MAX_URLS:
            return {"error": "invalid_count"}
        self.urls = []
        self.size = 0
        self.updated = time.monotonic()
        self.started = None
        self.last_success = None
        self.written = 0
        self.stop.clear()
        self.hold.clear()
        self.paused_at = None
        self.series = {}
        self.job = dict(job_id=secrets.token_hex(16), status="receiving",
                        expected=count, received=0, total=0, success=0, skipped=0, failed=0)
        return self.job.copy()

    def _append(self, offset, urls):
        if type(offset) is not int or offset != len(self.urls):
            return {"error": "invalid_offset"}
        if (not isinstance(urls, list) or not urls or
                len(self.urls) + len(urls) > self.job["expected"] or
                not all(isinstance(u, str) and 0 < len(u) <= 16384 for u in urls)):
            return {"error": "invalid_chunk"}
        try:
            size = sum(len(u.encode("utf-8")) for u in urls)
        except UnicodeError:
            return {"error": "invalid_chunk"}
        if self.size + size > MAX_BYTES:
            return {"error": "capture_too_large"}
        self.size += size
        self.urls.extend(urls)
        self.updated = time.monotonic()
        self.job["received"] = len(self.urls)
        return self.job.copy()

    def _snapshot(self):
        """Called under the job lock. Recompute on polls even between writes."""
        if not self.job:
            return {"status": "idle"}
        result = dict(self.job, mb_s=None, eta=None, elapsed=None)
        if self.series:
            result["series"] = [row[:] for row in self.series.values()]
        if self.hold.is_set() and result["status"] == "running":
            result["paused"] = True
            return result
        if result["status"] != "running" or self.started is None:
            return result
        now = time.monotonic()
        elapsed = now - self.started
        result["elapsed"] = round(elapsed, 1)
        if (elapsed <= 0 or self.last_success is None or
                now - self.last_success >= STALL_SECONDS or not self.written):
            return result
        result["mb_s"] = self.written / BYTES_PER_MB / elapsed
        done = result["success"]
        remaining = result["total"] - done - result["skipped"] - result["failed"]
        if elapsed >= 2 and done >= 2 and remaining > 0:
            result["eta"] = remaining * elapsed / done
        return result

    def handle(self, cmd, msg):
        with self.lock:
            state = self.job.get("status")
            if state == "receiving" and time.monotonic() - self.updated > UPLOAD_IDLE:
                self.urls.clear()
                self.job["status"] = state = "expired"
            if cmd == "get_download_status" and "job_id" not in msg:
                return self._snapshot()
            direct = cmd == "start_download" and "urls" in msg
            if cmd == "begin_download" or direct:
                if state in ("receiving", "validating", "running", "cancelling", "exporting"):
                    return {"error": "busy"}
                if not direct:
                    return self._begin(msg.get("count"))
                urls = msg["urls"]
                if "job_id" in msg or not isinstance(urls, list):
                    return {"error": "invalid_capture"}
                result = self._begin(len(urls))
                if "error" in result:
                    return result
                result = self._append(0, urls)
                if "error" in result:
                    self.job.clear()
                    return result
            elif not self.job or msg.get("job_id") != self.job["job_id"]:
                return {"error": "unknown_job"}
            elif cmd == "get_download_status":
                if state in ("validating", "running") and type(msg.get("paused")) is bool:
                    if msg["paused"] and not self.hold.is_set():
                        self.paused_at = time.monotonic()
                        self.hold.set()
                    elif not msg["paused"] and self.hold.is_set():
                        now = time.monotonic()
                        if self.started is not None:
                            self.started += now - max(self.paused_at, self.started)
                        if self.last_success is not None:
                            self.last_success += now - max(self.paused_at, self.last_success)
                        self.hold.clear()
                return self._snapshot()
            elif cmd == "cancel_download":
                self._cancel()
                return self._snapshot()
            elif state != "receiving":
                return {"error": "invalid_state"}
            elif cmd == "append_download":
                return self._append(msg.get("offset"), msg.get("urls"))
            if len(self.urls) != self.job["expected"]:
                return {"error": "incomplete_capture"}
            batch, self.urls = self.urls, []
            self.job["status"] = "validating"
            self.viewer = msg.get("viewer")
            self.listed = msg.get("listed") is True
            self.incremental = msg.get("incremental") is True and not self.listed
            if msg.get("paused") is True:
                self.paused_at = time.monotonic()
                self.hold.set()
            self.worker = threading.Thread(target=self._run, args=(batch,), daemon=False)
            try:
                self.worker.start()
            except RuntimeError:
                self.worker = None
                self.job.update(status="failed", reason="worker_unavailable")
            return self.job.copy()

    def _cancel(self):
        if self.job.get("status") == "receiving":
            self.urls.clear()
            self.job["status"] = "cancelled"
        elif self.job.get("status") in ("validating", "running"):
            self.stop.set()
            self.job["status"] = "cancelling"

    def close(self):
        with self.lock:
            self._cancel()
            thread = self.worker
        if thread:
            thread.join()

    def _progress(self, event):
        with self.lock:
            if event.get("event") == "start":
                # Exclude upload, validation and storage setup from transfer time.
                self.started = time.monotonic()
                return
            if event.get("event") == "parallel_limit":
                self.job["parallel_limit"] = event["limit"]
                return
            key = event.get("status")
            if event.get("event") != "instance_complete" or key not in ("success", "skipped", "failed"):
                return
            self.job[key] += 1
            if key == "success":
                self.written += event["bytes_written"]
                self.last_success = time.monotonic()

    def _run(self, urls):
        # Lazy imports keep ping and get_version independent of the DICOM stack.
        result = {"status": "failed", "reason": "download_error"}
        try:
            from .parser import parse_captured_urls
            from .downloader import AdaptiveLimit, Downloader, DownloadConfig
            from .desktop_storage import DesktopStorage, study_guard
            from .desktop_export import desktop_path
            from .models import DownloadResult

            try:
                from .sites import read_sites
                server = read_sites(self.root).get(self.viewer)
                origins = [server] if server else []
                if not isinstance(origins, list) or not origins:
                    raise ValueError
            except (OSError, ValueError, TypeError):
                result["reason"] = "origins_not_configured"
                return
            requests = parse_captured_urls(urls, origins)
            urls.clear()
            with self.lock:
                if self.stop.is_set():
                    return
                for req in requests:
                    self.series.setdefault(req.series_uid, [0, 0, 0])[0] += 1
                self.job.update(status="running", total=len(requests), parallel_limit=AdaptiveLimit.START)

            stop = self.stop
            owner = self

            class JobDownloader(Downloader):
                def download_one(self, request):
                    if stop.is_set():
                        return DownloadResult(request.object_uid, "cancelled")
                    outcome = super().download_one(request)
                    with owner.lock:
                        row = owner.series[request.series_uid]
                        if outcome.status in ("success", "skipped"):
                            row[1] += 1
                        elif outcome.status == "failed":
                            row[2] += 1
                    return outcome

            study_uid = requests[0].study_uid
            result["reason"] = "desktop_unavailable"
            with study_guard(study_uid):
                desktop = self.desktop
                if desktop is None:
                    if self.root != ROOT:
                        raise ValueError("Isolated hosts require an explicit desktop")
                    desktop = desktop_path()
                storage = DesktopStorage(desktop, study_uid, stop,
                                         previous=self.previous if self.incremental else None)
                self.previous = storage
                if stop.is_set():
                    return
                result["reason"] = "download_error"
                engine = JobDownloader(DownloadConfig(allowed_origins=origins, adaptive=True),
                                       storage, self._progress, stop=stop)
                engine.hold = self.hold
                engine.recover = True
                with engine._session as session:
                    session.trust_env = False
                    summary = engine.download_all(requests)
                state = "completed"
                if summary.failed:
                    state = "partial" if summary.success + summary.skipped else "failed"
                result = dict(status=state, success=summary.success, skipped=summary.skipped,
                              failed=summary.failed, desktop_count=storage.count)
                if isinstance(storage.bytes, int):
                    result["folder_bytes"] = storage.bytes
                if self.listed and not stop.is_set():
                    expected = {(r.series_uid, r.object_uid) for r in requests}
                    present = {(series, sop) for sop, (series, path) in storage._files.items()
                               if path.is_file() and storage._stamp(path) == storage.records[path][0]}
                    result.update(missing=len(expected - present), extra=len(present - expected),
                                  missingSeries=len({s for s,_ in expected}-{s for s,_ in present}))
                    if result["missing"]:
                        result["status"] = "partial"
                if storage.count:
                    from .desktop_export import _token
                    result["folder_key"] = _token(study_uid)
                if storage.problem:
                    result["reason"] = storage.problem
        except ValidationError:
            result["reason"] = "invalid_capture"
        except ImportError:
            result["reason"] = "missing_dependency"
        except Exception:
            # Exceptions can contain request URLs, paths or DICOM identifiers.
            pass
        finally:
            with self.lock:
                self.job.update(result)
                if self.stop.is_set():
                    self.job["status"] = "cancelled"

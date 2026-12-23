"""Core download orchestration with retry and concurrency control."""
import time
import threading
from statistics import median
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from typing import List, Optional, Callable
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.exceptions import InvalidHeader
from urllib3.util.retry import Retry

from .models import WadoRequest, DownloadResult, SummaryResult
from .desktop_storage import DesktopStorage
from .exceptions import DownloadError, DicomValidationError, UIDMismatchError, StorageError


# Retry configuration
DEFAULT_TIMEOUT = 30  # seconds
MAX_RETRIES = 3
BACKOFF_BASE = 1.0  # seconds
BACKOFF_MAX = 30.0  # seconds

# Transient HTTP status codes
TRANSIENT_STATUS = {429, 500, 502, 503, 504}


@dataclass
class DownloadConfig:
    """Configuration for download behavior."""
    max_workers: int = 4
    timeout: int = DEFAULT_TIMEOUT
    max_retries: int = MAX_RETRIES
    backoff_base: float = BACKOFF_BASE
    backoff_max: float = BACKOFF_MAX
    allowed_origins: List[str] = None
    adaptive: bool = False


class AdaptiveLimit:
    """One gate per job, shared by first attempts and retries."""
    START, FLOOR, CEILING = 8, 4, 12

    def __init__(self, stop, report):
        self.stop = stop
        self.report = report
        self.condition = threading.Condition()
        self.hold = threading.Event()
        self.limit = self.START
        self.active = 0
        self.samples = []
        self.baseline = None
        self.pause_until = self.grow_after = 0.
        self.epoch = 0

    def enter(self):
        with self.condition:
            while not self.stop.is_set():
                now = time.monotonic()
                if not self.hold.is_set() and self.active < self.limit and now >= self.pause_until:
                    self.active += 1
                    return (now, self.epoch)
                self.condition.wait(timeout=0.2)
            return None

    def leave(self, ticket, success, pressure, delay):
        start, epoch = ticket
        with self.condition:
            self.active -= 1
            now = time.monotonic()
            previous = self.limit
            if pressure:
                # Admit fewer new requests. Never abort data already in flight.
                reduce = epoch == self.epoch or now >= self.grow_after
                self.pause_until = max(self.pause_until, now + delay)
                self.grow_after = max(self.grow_after, self.pause_until + 10)
                self.samples.clear()
                if reduce:
                    self.limit = max(self.FLOOR, self.limit // 2)
                    self.epoch += 1
            elif epoch == self.epoch:
                if not success or now < self.grow_after:
                    self.samples.clear()
                else:
                    self.samples.append(now - start)
                    # React early to a sustained latency spike, not one slow image.
                    if len(self.samples) == self.limit and min(self.samples) > 5:
                        self.limit = max(self.FLOOR, self.limit - 2)
                        self.grow_after = now + 10
                        self.samples.clear()
                        self.epoch += 1
                    if len(self.samples) >= 2 * self.limit:
                        typical = median(self.samples)
                        self.samples.clear()
                        slow = typical > 5 or (self.baseline is not None and
                                typical > max(1.5, 2 * self.baseline))
                        if slow:
                            self.limit = max(self.FLOOR, self.limit - 2)
                            self.grow_after = now + 10
                        else:
                            self.limit = min(self.CEILING, self.limit + 1)
                            self.baseline = typical if self.baseline is None else (
                                0.75 * self.baseline + 0.25 * typical)
                        self.epoch += 1
            self.condition.notify_all()
            if self.limit != previous:
                self.report({"event": "parallel_limit", "limit": self.limit})



class Downloader:
    """Orchestrates parallel DICOM downloads with retry and progress reporting."""

    def __init__(
        self,
        config: DownloadConfig,
        storage: DesktopStorage,
        progress_callback: Optional[Callable[[dict], None]] = None,
        *, stop=None,
    ):
        self.config = config
        self.stop = stop if stop is not None else threading.Event()
        self.gate = None
        self.recover = False
        self.rate = 0
        self.pace_lock = threading.Lock()
        self.next_chunk = 0.
        self.hold = threading.Event()
        self.storage = storage
        self.progress_callback = progress_callback
        self._session = self._create_session()

    def _create_session(self) -> requests.Session:
        """Create a pooled HTTP session. Adaptive jobs control their own retries."""
        session = requests.Session()
        # Explicitly disable redirects
        session.max_redirects = 0
        session.trust_env = False

        # Configure retry for transient errors only
        retry_strategy = Retry(
            total=self.config.max_retries,
            backoff_factor=self.config.backoff_base,
            status_forcelist=TRANSIENT_STATUS,
            allowed_methods=["GET"],
            raise_on_status=False,
        )
        # In adaptive mode the gate must see every transient response before retrying.
        adapter = HTTPAdapter(max_retries=0 if self.config.adaptive else retry_strategy,
                              pool_maxsize=AdaptiveLimit.CEILING if self.config.adaptive else 10)
        session.mount("http://", adapter)
        session.mount("https://", adapter)
        return session

    def _emit_progress(self, event: dict) -> None:
        """Emit progress event as JSONL to stdout."""
        if self.progress_callback:
            self.progress_callback(event)
        else:
            sys.stdout.write(json.dumps(event) + "\n")
            sys.stdout.flush()

    def download_one(self, request: WadoRequest) -> DownloadResult:
        """Download a single DICOM instance."""
        # Check if already completed (resume)
        if self.storage.exists_and_valid(request):
            result = DownloadResult(
                object_uid=request.object_uid,
                status="skipped",
                study_uid=request.study_uid,
                series_uid=request.series_uid,
                file_path=str(self.storage.get_destination_path(request)),
            )
            self._emit_progress({
                "event": "instance_complete",
                "status": "skipped",
            })
            return result

        last_error = None
        # One delayed recovery attempt for transient failures in native jobs.
        attempts = self.config.max_retries + int(self.recover)
        for attempt in range(attempts + 1):
            ticket = self.gate.enter() if self.gate else None
            if self.gate and ticket is None:
                return DownloadResult(request.object_uid, "cancelled")
            pressure = success = False
            delay = 0.
            backoff = min(self.config.backoff_base * (2 ** attempt), self.config.backoff_max)
            resp = None
            try:
                resp = self._session.get(
                    request.url,
                    timeout=self.config.timeout, stream=True, allow_redirects=False,
                )
                if resp.status_code == 200:
                    if self.rate:
                        chunks = []
                        for block in resp.iter_content(32768):
                            with self.pace_lock:
                                now = time.monotonic()
                                self.next_chunk = max(now,self.next_chunk) + len(block)/self.rate
                                delay_read = self.next_chunk-now
                            if self.stop.wait(delay_read):
                                return DownloadResult(request.object_uid, "cancelled")
                            chunks.append(block)
                        content = b"".join(chunks)
                    else:
                        content = resp.content
                    if not content:
                        last_error = DownloadError("Empty response body")
                        break
                    if self.stop.is_set():
                        return DownloadResult(request.object_uid, "cancelled")
                    dest = self.storage.write_dicom(request, content)
                    success = True
                    result = DownloadResult(
                        object_uid=request.object_uid, status="success",
                        study_uid=request.study_uid, series_uid=request.series_uid,
                        file_path=str(dest), bytes_written=len(content),
                    )
                    self._emit_progress({"event": "instance_complete", "status": "success",
                                         "bytes_written": result.bytes_written})
                    return result
                pressure = resp.status_code in TRANSIENT_STATUS
                last_error = DownloadError(f"HTTP {resp.status_code}", transient=pressure,
                                           status_code=resp.status_code)
                if not pressure:
                    break
                if self.gate:
                    # Honor server pauses across all workers, including HTTP-date values.
                    delay = backoff
                    value = getattr(resp, "headers", {}).get("Retry-After")
                    if value:
                        try:
                            delay = max(delay, Retry().parse_retry_after(value))
                        except (InvalidHeader, ValueError, OverflowError):
                            pass
            except (requests.exceptions.Timeout, requests.exceptions.ConnectionError,
                    requests.exceptions.ChunkedEncodingError):
                pressure = True
                last_error = DownloadError("Connection interrupted", transient=True)
            except (requests.exceptions.RequestException, DicomValidationError,
                    UIDMismatchError, StorageError) as exc:
                last_error = DownloadError(str(exc), transient=False)
                break
            finally:
                try:
                    if resp is not None and hasattr(resp, "close"):
                        resp.close()
                finally:
                    if self.gate:
                        self.gate.leave(ticket, success, pressure, delay)

            if attempt < attempts:
                if self.recover and attempt == self.config.max_retries:
                    backoff = max(10., backoff)
                if self.gate:
                    if self.stop.wait(backoff):
                        return DownloadResult(request.object_uid, "cancelled")
                else:
                    time.sleep(backoff)


        # All retries exhausted
        result = DownloadResult(
            object_uid=request.object_uid,
            status="failed",
            error=str(last_error) if last_error else "Unknown error",
            study_uid=request.study_uid,
            series_uid=request.series_uid,
        )
        self._emit_progress({
            "event": "instance_complete",
            "status": "failed",
            "error": "transient" if last_error and last_error.transient else "permanent",
        })
        return result

    def download_all(self, requests: List[WadoRequest]) -> SummaryResult:
        """Download all instances with controlled concurrency."""
        self.gate = AdaptiveLimit(self.stop, self._emit_progress) if self.config.adaptive else None
        if self.gate:
            self.gate.hold = self.hold
        start_time = time.monotonic()

        self._emit_progress({
            "event": "start",
            "total": len(requests),
        })

        results = []
        workers = self.gate.CEILING if self.gate else self.config.max_workers
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = {executor.submit(self.download_one, req): req for req in requests}
            for future in as_completed(futures):
                try:
                    result = future.result()
                    results.append(result)
                except Exception as e:
                    req = futures[future]
                    result = DownloadResult(
                        object_uid=req.object_uid,
                        status="failed",
                        error=str(e),
                        study_uid=req.study_uid,
                        series_uid=req.series_uid,
                    )
                    results.append(result)
                    self._emit_progress({"event": "instance_complete", "status": "failed"})

        duration = time.monotonic() - start_time
        success = sum(1 for r in results if r.status == "success")
        failed = sum(1 for r in results if r.status == "failed")
        skipped = sum(1 for r in results if r.status == "skipped")

        summary = SummaryResult(
            total=len(requests),
            success=success,
            failed=failed,
            skipped=skipped,
            duration_sec=duration,
            study_uid=requests[0].study_uid if requests else None,
        )

        self._emit_progress({
            "event": "summary",
            "total": summary.total,
            "success": summary.success,
            "failed": summary.failed,
            "skipped": summary.skipped,
            "duration_sec": round(summary.duration_sec, 2),
        })

        return summary

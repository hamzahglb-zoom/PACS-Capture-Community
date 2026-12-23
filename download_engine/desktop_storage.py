"""Single-copy storage for native downloads."""
import ctypes
import io
import os
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path

from pydicom import dcmread

from .desktop_export import _label, _safe, _token, instance_name, study_folder
from .exceptions import DicomValidationError, StorageError, UIDMismatchError
from .storage import validate_dataset


@contextmanager
def study_guard(study_uid):
    """Prevent two Windows native ports from creating competing study folders."""
    if os.name != "nt":
        yield
        return
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    kernel.CreateMutexW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    ctypes.set_last_error(0)
    handle = kernel.CreateMutexW(None, False, "Local\\PACSCommunity-" + _token(study_uid))
    error = ctypes.get_last_error()
    if not handle:
        raise StorageError("Study lock unavailable")
    try:
        if error == 183:  # ERROR_ALREADY_EXISTS
            raise StorageError("Study already active")
        yield
    finally:
        kernel.CloseHandle(handle)


class DesktopStorage:
    """Index validated files by SOP UID, without a second on-disk cache."""

    def __init__(self, desktop, study_uid, stop=None, *, previous=None):
        self.desktop = Path(desktop)
        self.uid = study_uid
        self.key = _token(study_uid)
        self._lock = threading.Lock()
        self._files = {}
        self.records = {}
        self.bytes = 0
        self._identity = {}
        self.problem = None
        self.folder = study_folder(self.desktop, self.key)
        if self.folder:
            for path in self.folder.glob("*.dcm"):
                if stop is not None and stop.is_set():
                    return
                _safe(path)
                stamp = self._stamp(path)
                cached = previous.records.get(path) if previous and previous.uid == self.uid else None
                if cached and cached[0] == stamp:
                    _, uid, series, tags = cached
                else:
                    ds = dcmread(path)
                    validate_dataset(ds)
                    uid, series = str(ds.SOPInstanceUID), str(ds.SeriesInstanceUID)
                    tags = self._tags(ds)
                    if self._stamp(path) != stamp:
                        raise StorageError("File changed during validation")
                self.records[path] = (stamp, uid, series, tags)
                self.bytes += stamp[2]
                if uid in self._files:
                    raise StorageError("Duplicate saved instance")
                self._identity = self._check_identity(tags)
                self._files[uid] = (series, path)

    @staticmethod
    def _stamp(path):
        st = path.stat()
        return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns

    @staticmethod
    def _tags(ds):
        return {k: str(ds.get(k) or "") for k in ("PatientName","PatientID","StudyInstanceUID")}

    def _check_identity(self, ds):
        if str(ds.get("StudyInstanceUID")) != self.uid:
            raise UIDMismatchError("Study mismatch")
        candidate = self._identity.copy()
        for key in ("PatientName", "PatientID"):
            value = str(ds.get(key) or "").strip().casefold()
            if value and candidate.setdefault(key, value) != value:
                raise UIDMismatchError("Conflicting patient tags")
        return candidate

    @property
    def count(self):
        return len(self._files)

    def exists_and_valid(self, request):
        with self._lock:
            entry = self._files.get(request.object_uid)
            if request.study_uid != self.uid or (entry and request.series_uid != entry[0]):
                self.problem = "study_conflict"
                raise UIDMismatchError("Conflicting series")
            if entry:
                _safe(entry[1])
                if entry[1].is_file():
                    return True

        return False

    def get_destination_path(self, request):
        return self._files[request.object_uid][1]

    def write_dicom(self, request, data):
        try:
            ds = dcmread(io.BytesIO(data))
            validate_dataset(ds)
        except Exception:
            raise DicomValidationError("Invalid DICOM response") from None
        if (str(ds.StudyInstanceUID), str(ds.SeriesInstanceUID), str(ds.SOPInstanceUID)) != (
                request.study_uid, request.series_uid, request.object_uid):
            raise UIDMismatchError("Instance mismatch")
        with self._lock:
            try:
                identity = self._check_identity(ds)
                if self.folder is None:
                    self.folder = study_folder(self.desktop, self.key, _label(ds))
                _safe(self.folder.parent)
                _safe(self.folder)
                dest = self.folder / instance_name(ds)
                _safe(dest)
                self._publish(dest, data)
                stamp = self._stamp(dest)
                self.records[dest] = (stamp, request.object_uid, request.series_uid, self._tags(ds))
                self.bytes += stamp[2]
                self._identity = identity
                self._files[request.object_uid] = (request.series_uid, dest)
                return dest
            except UIDMismatchError:
                self.problem = "study_conflict"
                raise
            except (OSError, ValueError):
                self.problem = "desktop_unavailable"
                raise StorageError("Desktop write failed") from None

    @staticmethod
    def _publish(dest, data):
        # Publish a complete, verified file without replacing an existing path.
        tmp = tempfile.NamedTemporaryFile(dir=dest.parent, suffix=".part", delete=False)
        staging = Path(tmp.name)
        try:
            with tmp:
                tmp.write(data)
                tmp.flush()
                tmp.seek(0)
                if tmp.read() != data:
                    raise OSError("Incomplete write")
            if os.name == "nt":
                staging.rename(dest)
            else:
                os.link(staging, dest)
        finally:
            staging.unlink(missing_ok=True)

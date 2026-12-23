"""Local history actions. Never accept a filesystem path from Chrome."""
import hashlib
import os
import re

from .desktop_export import desktop_path, study_folder, _safe, _token
from .desktop_storage import DesktopStorage, study_guard
from pydicom import dcmread


def handle(message):
    key = message.get("key")
    if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{12}", key):
        return {"error": "invalid_key"}
    try:
        desktop = desktop_path()
        folder = study_folder(desktop, key)
        if not folder:
            return {"error": "missing_folder"}
        if message["command"] == "open_study":
            if os.name != "nt":
                import subprocess
                subprocess.Popen(["xdg-open", str(folder)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                os.startfile(str(folder), "explore")
            return {"opened": True}
        if message["command"] == "study_label":
            return {"label": folder.name[:-15]}
        first = next(folder.glob("*.dcm"))
        _safe(first)
        uid = str(dcmread(first, specific_tags=["StudyInstanceUID"]).StudyInstanceUID)
        if _token(uid) != key:
            raise ValueError()
        with study_guard(uid):
            storage = DesktopStorage(desktop, uid)
            if not storage.count:
                raise ValueError()
            # DICOM JSON instance inventory, sorted by series and SOP UID.
            entries = sorted(series + "/" + sop for sop, (series, _) in storage._files.items())
            digest = hashlib.sha256(("\n".join(entries)).encode("ascii")).hexdigest()
            return {"count": len(entries), "digest": digest}
    except Exception:
        return {"error": "folder_unavailable"}

"""Study and instance paths. Labels never use patient names."""
import hashlib
import re
from .paths import ROOT


def desktop_path():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    _safe(ROOT)
    return ROOT


def _label(ds):
    return "Study"


def _token(uid):
    return hashlib.sha256(uid.encode("ascii")).hexdigest()[:12]


def _number(value):
    s = str(value)
    return s.zfill(5) if re.fullmatch(r"[0-9]{1,9}", s) else "00000"


def _safe(path):
    if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
        raise ValueError("Linked path")


def instance_name(ds):
    series = _number(ds.get("SeriesNumber"))
    instance = _number(ds.get("InstanceNumber"))
    return f"S{series}_I{instance}_{_token(str(ds.SOPInstanceUID))}.dcm"


def study_folder(desktop, key, label=None):
    """Look up a study by key. Only create folders when a label is available."""
    if not desktop.is_dir():
        raise OSError("Desktop unavailable")
    parent = desktop / "Studies"
    _safe(parent)
    if not parent.exists() and label is None:
        return None
    if label is not None:
        parent.mkdir(mode=0o700, exist_ok=True)
    suffix = " [" + key + "]"
    # Keep the first label if another series later supplies different metadata.
    matches = [p for p in parent.iterdir() if p.name.endswith(suffix)]
    if len(matches) > 1:
        raise ValueError("Ambiguous destination")
    if matches:
        _safe(matches[0])
        if not matches[0].is_dir():
            raise ValueError("Destination is not a folder")
        return matches[0]
    if label is None:
        return None
    # Leave room for the file name on ordinary Windows paths. Long-path
    # enabled environments can already have a very deep Desktop directory.
    budget = max(96, 410 - len((str(parent) + suffix).encode("utf-16le")))
    while len(label.encode("utf-16le")) > budget:
        label = label[:-1]
    folder = parent / (label + suffix)
    _safe(folder)
    folder.mkdir(mode=0o700, exist_ok=True)
    return folder

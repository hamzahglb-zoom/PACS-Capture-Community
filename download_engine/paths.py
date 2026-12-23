"""Per-user state is always outside the source checkout."""
import os
from pathlib import Path

BASE = Path(os.environ["LOCALAPPDATA"]) if os.name == "nt" else Path.home() / ".local" / "share"
ROOT = BASE / "PACSCaptureCommunity"

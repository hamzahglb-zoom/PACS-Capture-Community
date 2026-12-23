"""Bind the per-user native host to exactly one unpacked extension ID."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import struct
import sys
import sysconfig

from .paths import ROOT

HOST = "org.pacscapture.community"
REGISTRY = r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + HOST


def manifest(extension, path):
    if not re.fullmatch("[a-p]{32}", extension):
        raise ValueError("Copy the 32-letter ID from chrome://extensions.")
    return {"name": HOST, "description": "PACS Capture Community",
            "path": str(path), "type": "stdio",
            "allowed_origins": ["chrome-extension://" + extension + "/"]}


def probe(path):
    body = b'{"id":1,"command":"ping"}'
    result = subprocess.run([str(path)], input=struct.pack("<I", len(body)) + body,
                            capture_output=True, timeout=15, check=True)
    frame = result.stdout
    if (len(frame) < 4 or struct.unpack("<I", frame[:4])[0] != len(frame)-4
            or json.loads(frame[4:]) != {"id": 1, "status": "pong"}):
        raise RuntimeError("Host failed the native messaging test.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extension_id", nargs="?")
    parser.add_argument("--remove", action="store_true")
    parser.add_argument("--chromium", action="store_true", help="Linux Chromium instead of Google Chrome")
    args = parser.parse_args()
    windows = os.name == "nt"
    if not windows and not sys.platform.startswith("linux"):
        parser.error("Registration supports Windows and Linux only.")
    if windows:
        import winreg
        target = ROOT
    else:
        browser = "chromium" if args.chromium else "google-chrome"
        target = Path.home() / ".config" / browser / "NativeMessagingHosts"
    output = target / (HOST + ".json")
    if args.remove:
        if windows:
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REGISTRY)
            except FileNotFoundError:
                pass
        output.unlink(missing_ok=True)
        print("Community host unregistered. Studies and settings were retained.")
        return
    path = Path(sysconfig.get_path("scripts")) / ("pacs-community-host.exe" if windows else "pacs-community-host")
    try:
        data = manifest(args.extension_id or "", path)
    except ValueError as exc:
        parser.error(str(exc))
    probe(path)
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    output.write_text(json.dumps(data, indent=2), encoding="utf-8")
    if windows:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REGISTRY) as key:
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(output))
    print("Host ping passed. Registered for", args.extension_id)
    print("Study directory:", ROOT / "Studies")


if __name__ == "__main__":
    main()

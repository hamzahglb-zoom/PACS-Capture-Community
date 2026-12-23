"""Run from the repository root on a Windows x64 build machine."""
from pathlib import Path
from importlib import metadata
import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "dist"
KEY = (HERE / "extension-public.b64").read_text().strip()
DIGEST = hashlib.sha256(base64.b64decode(KEY, validate=True)).hexdigest()
ID = ''.join(chr(97 + int(c, 16)) for c in DIGEST[:32])
NAME = "org.pacscapture.community"


def prepare():
    ext = OUT / "extension"
    ext.mkdir(parents=True, exist_ok=True)
    for p in (ROOT / "extension").iterdir():
        if p.suffix in {".html", ".js", ".css"}:
            shutil.copyfile(p, ext / p.name)
    manifest = json.loads((ROOT / "extension/manifest.json").read_text(encoding="utf8"))
    manifest.update(key=KEY, version="0.2.0")
    (ext / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf8")
    native = dict(name=NAME, description="PACS Capture Community", type="stdio",
                  path=r"host\PACS-Host.exe", allowed_origins=[f"chrome-extension://{ID}/"])
    (OUT / (NAME+".json")).write_text(json.dumps(native, indent=2), encoding="utf8")


def notices():
    folder = OUT / "notices"
    folder.mkdir(exist_ok=True)
    shutil.copyfile(Path(sys.base_prefix) / "LICENSE.txt", folder / "Python.txt")
    for pkg in ("requests", "certifi", "urllib3", "idna", "charset-normalizer",
                "pydicom", "pyinstaller", "packaging"):
        dist = metadata.distribution(pkg)
        for i, f in enumerate(dist.files or []):
            if f.name.lower().startswith(("license", "copying", "notice")):
                shutil.copyfile(dist.locate_file(f), folder / f"{pkg}-{dist.version}-{i}.txt")
    (folder / "components.txt").write_text(subprocess.check_output(
        [sys.executable, "-m", "pip", "list", "--format=freeze"], text=True), encoding="utf8")


if __name__ == "__main__":
    os.chdir(ROOT)
    prepare()
    notices()
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
                    "--onedir", "--console", "--noupx", "--paths", str(ROOT),
                    "--name", "PACS-Host", "--exclude-module", "playwright",
                    "--exclude-module", "numpy", "--exclude-module", "matplotlib",
                    "--exclude-module", "tkinter", str(HERE / "host.py")], check=True)
    for sample in (OUT / "PACS-Host").rglob("*.dcm"):
        sample.unlink()
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run([str(csc), "/nologo", "/target:winexe", "/r:System.Windows.Forms.dll",
                    "/r:System.Drawing.dll", "/out:" + str(OUT / "Chrome Setup.exe"), str(HERE / "Guide.cs")], check=True)
    iscc = shutil.which("iscc") or str(Path(os.environ["ProgramFiles(x86)"]) / "Inno Setup 6/ISCC.exe")
    subprocess.run([iscc, str(HERE / "setup.iss")], check=True)
    exe = ROOT / "output/PACS-Capture-Setup.exe"
    checksum = hashlib.sha256(exe.read_bytes()).hexdigest()
    print("Installer SHA256", checksum)
    (exe.parent / "SHA256.txt").write_text(checksum + "  " + exe.name + "\n", encoding="ascii")

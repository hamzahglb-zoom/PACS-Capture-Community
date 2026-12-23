"""Disposable Windows runner only. Exercise the exact installer, Chrome and loopback."""
from pathlib import Path
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import winreg
import shutil

if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("Only run on a new GitHub-hosted Windows runner.")

from build import ROOT, ID, NAME
sys.path.insert(0, str(ROOT))
from demo import Demo, ThreadingHTTPServer, STUDY, OBJECTS, path_for
import pydicom

BASE = Path(os.environ["LOCALAPPDATA"])
APP = BASE / "Programs/PACS Capture Community"
DATA = BASE / "PACSCaptureCommunity"
REG = "Software\\Google\\Chrome\\NativeMessagingHosts\\" + NAME
EXE = ROOT / "output/PACS-Capture-Setup.exe"
HOST = APP / "host/PACS-Host.exe"
FLAGS = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-"]


def registered():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG) as k:
            return Path(winreg.QueryValueEx(k, "")[0])
    except FileNotFoundError:
        return None


def install():
    subprocess.run([EXE, *FLAGS], check=True, timeout=100)
    assert registered() == APP / (NAME + ".json")
    manifest = json.loads(registered().read_text())
    assert APP / manifest["path"] == HOST
    assert manifest["allowed_origins"] == [f"chrome-extension://{ID}/"]
    assert json.loads((APP / "extension/manifest.json").read_text())["version"] == "0.2.0"
    assert not list(APP.rglob("*.dcm"))
    subprocess.run([APP / "Chrome Setup.exe", "--check"], check=True, timeout=15)
    subprocess.run([HOST, "--self-test"], check=True, timeout=20)
    print("PASS installed EXE, registration, guide and host ping", flush=True)


def call(proc, command, **kwargs):
    msg = json.dumps(dict(command=command, id=1, **kwargs)).encode()
    proc.stdin.write(struct.pack("<I", len(msg))+msg)
    proc.stdin.flush()
    length, = struct.unpack("<I", proc.stdout.read(4))
    res = json.loads(proc.stdout.read(length))
    assert res.get("id") == 1 and "error" not in res, res
    return res


def transfer(origin):
    with subprocess.Popen([HOST], cwd=APP, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        try:
            assert call(p, "get_sites")["sites"] == []
            call(p, "save_site", viewer=origin, server=origin)
            for expected in [3,0]:
                job = call(p, "start_download", viewer=origin, urls=[origin + path_for(o) for o in OBJECTS])
                for _ in range(160):
                    job = call(p, "get_download_status", job_id=job["job_id"])
                    if job["status"] in ("failed", "completed", "partial"):
                        break
                    time.sleep(.1)
                assert job["status"] == "completed" and job["success"] == expected and job["skipped"] == 3-expected, job
                assert call(p, "audit_study", key=job["folder_key"])["count"] == 3
            assert call(p, "remove_site", viewer=origin)["sites"] == []
        finally:
            p.stdin.close()
            p.wait(timeout=15)
    files = list(DATA.rglob("*.dcm"))
    assert len(files)==3 and {pydicom.dcmread(x).SOPInstanceUID for x in files} == set(OBJECTS)
    print("PASS three synthetic files downloaded, three skipped on repeat, inventory verified")


def browser_test(origin):
    from playwright.sync_api import sync_playwright, expect
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        def launch(ext, profile):
            return pw.chromium.launch_persistent_context(str(Path(tmp)/profile), channel="chromium",
                headless=True, args=[f"--disable-extensions-except={ext}",f"--load-extension={ext}"])
        root = f"chrome-extension://{ID}/"
        ext = APP / "extension"
        with launch(ext, "exact") as context:
            popup = context.new_page()
            popup.goto(root+"popup.html")
            popup.locator("summary").first.click()
            popup.locator("#btnTestNative").click()
            try:
                expect(popup.locator("#nativeStatusText")).to_have_text("Connected", timeout=15000)
            finally:
                print("Browser host diagnostic:", popup.locator("#nativeVersionInfo").inner_text())
            print("PASS installed extension connected in", popup.evaluate("navigator.userAgent"))
        # For unattended UI tests, give only the synthetic origin to a temporary
        # test copy at load time. The installer retains optional permissions.
        test_ext = Path(tmp)/"test-extension"
        shutil.copytree(ext,test_ext)
        f = test_ext/"manifest.json"
        manifest = json.loads(f.read_text())
        manifest["host_permissions"] = ["http://127.0.0.1/*"]
        f.write_text(json.dumps(manifest))
        with launch(test_ext, "demo") as context:
            options = context.new_page()
            options.goto(root+"options.html")
            options.on("dialog", lambda d:d.accept())
            expect(options.locator("#list")).to_contain_text("No sites saved",timeout=12000)
            options.locator("#viewer").fill(origin)
            options.locator("#save").click()
            expect(options.locator("#status")).to_contain_text("Site saved",timeout=10000)
            panel = context.new_page()
            panel.goto(root+"panel.html")
            page = context.new_page()
            page.goto(origin+"/?studyUID="+STUDY)
            page.bring_to_front()
            def send(typ, **kwargs):
                return panel.evaluate("m=>chrome.runtime.sendMessage(m)",dict(type=typ,**kwargs))
            res = send("START_CAPTURE")
            assert res["success"],res
            page.get_by_role("button",name="Load three images").click()
            expect(panel.locator("#images")).to_have_text("3",timeout=8000)
            assert send("STOP_CAPTURE")["urlCount"] == 3
            panel.bring_to_front()
            panel.locator("#download").click()
            expect(panel.locator("#success")).to_have_text("3",timeout=20000)
            assert len(list(DATA.rglob("*.dcm"))) == 3
            print("PASS browser capture, panel and three real loopback transfers")


if __name__ == "__main__":
    assert not APP.exists() and not DATA.exists() and not registered()
    install()
    with ThreadingHTTPServer(("127.0.0.1",0),Demo) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        transfer(origin)
        install()
        assert len(list(DATA.rglob("*.dcm"))) == 3
        for file in DATA.rglob("*.dcm"):
            assert pydicom.dcmread(file).PatientID == "SYNTHETIC"
            file.unlink()
        browser_test(origin)
        server.shutdown()
    subprocess.run([APP / "unins000.exe", *FLAGS], check=True,timeout=80)
    for _ in range(100):
        if not registered() and not HOST.exists():
            break
        time.sleep(.1)
    assert not registered() and not HOST.exists()
    assert len(list(DATA.rglob("*.dcm"))) == 3
    print("PASS uninstall removed registration and preserved study files")

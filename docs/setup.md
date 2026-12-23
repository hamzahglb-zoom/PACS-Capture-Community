# Setup and removal

## Linux desktop preview

Use a regular desktop installation of Google Chrome or Chromium with Python 3.12+. Sandboxed browser packages and managed browser policies may prevent native messaging. Load the unpacked extension first and copy its ID.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install .
.venv/bin/pacs-community-register YOUR_EXTENSION_ID
.venv/bin/python demo.py
```

For Chromium add `--chromium` to the registration command. Follow the demo in the README. The host stores settings and studies in `~/.local/share/PACSCaptureCommunity`. Opening a folder requires xdg-open.

## If no images appear

- Test the connection. A successful registration ping checks local execution. Chrome still needs the correct host registration and extension ID.
- Check the scheme, address and port of both origins. Reapprove the site if Chrome access was revoked.
- Start capture before loading the synthetic images. Closing Chrome’s debugging banner stops capture.
- Static images, JPEG previews and WADO-RS are outside this version’s scope. Never disable a server login or certificate check to make a viewer work.

## Remove

Stop active jobs, clear the session, disable restart recovery and remove saved sites. Run the registration command with `--remove` in place of the ID. Keep `--chromium` if used. Remove the extension in Chrome. Remove the project directory and its virtual environment if no longer needed.

Unregistration leaves the study files and settings in the per-user data directory. Review them separately under your organisation’s retention rules. The Community edition does not register or remove any other native messaging host.

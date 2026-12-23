# PACS Capture Community

Save DICOM images from an authorised WADO-URI viewer to a local folder. The Chrome extension observes requests for a study. A Python companion fetches each selected instance from the approved server, checks identifiers, and skips valid files already on disk.

**Developer preview · 0.1.0 · MIT**
Start with the included synthetic viewer. This build has no preconfigured hospital addresses. It is intended for evaluation with test data. It has not been validated for diagnostic use.

![Three synthetic instances pass from a viewer through Chrome to a local folder. A repeated download skips all three.](docs/workflow.svg)

## What works

- Capture from a tab on an approved viewer, follow progress in a side panel and pause or cancel transfers.
- Deduplicate SOP Instance UIDs, reject mixed studies and check study, series and instance identifiers against each received object.
- Compare a saved inventory with an authorised DICOM JSON list. Where compatible, preview the matching list before requesting any additional images.
- Keep automatic capture, automatic downloads, persistent history and restart recovery off by default.

**A completed capture covers observed requests only.** A viewer can preload a subset, use a cache, or fetch previews. Verify the expected series and instances independently. A matching list can itself be incomplete.

## Install on Windows

Use a current desktop version of Chrome and 64-bit Python 3.12 or later. Keep the extracted project in a permanent, user-controlled directory. These instructions use PowerShell in the project root. No administrator rights are required.

1. In `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `extension` directory. Copy the 32-letter ID shown for **PACS Capture Community**.
2. Install the host into an isolated environment. Replace `YOUR_EXTENSION_ID` with the ID you copied.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install .
.\.venv\Scripts\pacs-community-register.exe YOUR_EXTENSION_ID
```

3. The registration command tests the host and registers only this extension under the current Windows account. Open the extension, expand **Tools** and select **Test connection**. Expect **Connected**. If you move the folder, repeat setup with the current extension ID.

If you use a later Python version, adjust the launcher version in the first command. Linux instructions and removal steps are in [Setup](docs/setup.md).

## Run the synthetic demo

Start the server from the same folder and leave its terminal open.

```powershell
.\.venv\Scripts\python.exe demo.py
```

1. Open [the local demo](http://127.0.0.1:8765/?studyUID=2.25.90001). In **Tools → Manage sites**, enter `http://127.0.0.1:8765` as the viewer and leave the DICOM server blank. Add the site and approve the local permission.
2. Return to the demo tab and click **Start capture** in the extension. Chrome displays a debugging banner. Click **Load three images** in the demo.
3. Open the extension and check for **3 images** and **1 series**. Choose **Stop capture**, then **Download DICOM**. Open **Downloads** and check for three files in one study folder.
4. Stop the server with Ctrl+C. Remove the demo site when finished.

The default Windows directory is `%LOCALAPPDATA%\PACSCaptureCommunity\Studies`. A study folder uses a short identifier. **The DICOM contents retain the original patient metadata and image pixels.** Treat them as sensitive, even when the folder name contains no patient name.

## Compatibility and limits

| Area | Behaviour |
| --- | --- |
| Transport | HTTPS. Plain HTTP is restricted to loopback for testing. |
| Requests | GET requests to a path ending in /wado, with requestType=WADO, contentType=application/dicom and exactly one studyUID, seriesUID and objectUID. |
| Authentication | No browser cookies or login headers are copied. Extra query parameters, signed URLs and redirects are unsupported. Use the vendor export if the host needs browser credentials. |
| Limits | Up to 20,000 URLs and 32 MiB of URL data per batch. Large image responses use memory. |
| Availability | Chrome and its native host must stay open during transfers. No tray app or bundled runtime is included. |

See [privacy and permissions](SECURITY.md) before enabling access. [Contributing](CONTRIBUTING.md) covers tests and feedback. The [release notes](CHANGELOG.md) describe verification and remaining checks.

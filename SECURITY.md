# Privacy and security

Run the synthetic demo first. Use only a viewer and server you administer or have explicit permission to export from, on an approved device. This developer preview has no independent security assessment.

## What leaves the browser

Chrome’s debugger permission can expose network details from the attached tab. Capture attaches to a configured viewer, examines requests and retains matching WADO-URI URLs. Chrome grants site access at host level across ports. The application additionally checks exact origin and port. Use a dedicated profile. Remove a site and review Chrome permissions after testing.

The native host receives selected URLs and downloads directly from the approved server. A list check can fetch a study-scoped JSON inventory from that server. There is no analytics service. The registered extension ID is trusted, so protect the unpacked source directory and your user account.

## Stored information

- Local settings contain viewer and server origins. Chrome session storage can contain study identifiers, approved URLs and diagnostics. Stop capture and clear the session after use.
- Optional history stores transfer summaries and study keys. Optional restart recovery stores supported unfinished jobs encrypted with a key in the same Chrome profile. Anyone with access to that profile may be able to recover them.
- DICOMs are written locally without de-identification or application-level file encryption. Identifiers can be present in metadata and pixels. Use appropriate access controls and encrypted storage. Never sync these folders to an unapproved cloud service.
- Clearing history does not erase studies. Removing a site does not recall files already downloaded.

## Reporting

Use GitHub private vulnerability reporting if enabled. Otherwise open a public issue requesting a private reporting channel, without including the details. Never post patient data, real URLs, identifiers, cookies, HAR files, screenshots of clinical systems or credentials. Provide synthetic reproductions only.

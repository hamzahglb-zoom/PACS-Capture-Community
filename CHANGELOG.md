# Release notes

## 0.1.0 · Developer preview

First Community source package, adapted from the 3.5.1 pilot. A distinct native host and storage directory separate the two editions. Site approval is explicit. The package includes a loopback demo and excludes the bundled Windows runtime, installer and desktop queue.

Local verification used Python 3.12 and Node.js 24 on Linux. Twelve Python tests and two Node tests passed. The synthetic transfer saved three instances and skipped three on retry. The Chrome APIs in the integration test are simulated.

Before a stable release, verify a clean Windows installation, live Chrome permissions, connection, capture, pause, resume, list comparison and removal. Verify Linux browser registration separately. No real clinical system or patient data is needed for these checks.

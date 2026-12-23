# Contributing

Install the package as described in the README. With your Python environment active, use Node.js 22+ and run the tests from the repository root.

```sh
python -m unittest discover -s tests
node --test tests/integration.mjs
```

The integration test runs the service worker with simulated Chrome APIs. It launches a real Python host and loopback server in an isolated user directory. It never needs an external PACS.

For a bug report, give your OS, Chrome and Python versions, steps using the synthetic demo, and expected and actual counts. Describe where the result diverges. Use synthetic data only. See [security reporting](SECURITY.md) for sensitive issues.

Keep pull requests focused. Include a regression test and explain any new permission or persistence. Verify the Windows installation, site removal and repeated capture in an isolated Chrome profile before proposing a stable release.

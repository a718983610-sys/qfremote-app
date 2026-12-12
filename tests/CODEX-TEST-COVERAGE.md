# QFR-300-CODEX-TEST-COVERAGE-20261212-001

Base: `d0a08ed3a70fccd26eb278b50bace4c266a77e1f`.
Branch: `ci/codex-test-coverage`. Product source, dependency manifests and existing
tests are unchanged. No merge, release, production data or real payment is used.

Run all 67 added cases from the repository root:

```sh
bash tests/run-codex-coverage.sh
```

Prerequisites: Node 24, Flutter 3.47.8 / Dart 3.13.7 (matching existing Android CI),
`flutter pub get` in `android-app`, and `npm install --ignore-scripts
--no-package-lock` in `server/webapp/tests`. Install the Playwright Chromium build
with `npx playwright install chromium` in that directory. Use a writable
`PLAYWRIGHT_BROWSERS_PATH` if the default cache is read-only. `FLUTTER_BIN` may point
to an installed Flutter binary. No system-wide packages need changing.

| Added file | Cases | Level and purpose |
|---|---:|---|
| `windows/test/codex-workflow-test.js` | 7 | Loopback login HTTP; ticket lifecycle and late-response cancellation with injected transport |
| `android-app/test/codex_license_http_test.dart` | 5 | Real loopback HTTP for activation, claim, bind and authorization failures; HttpOverrides redirects URL construction |
| `android-app/test/data/services/codex_device_http_test.dart` | 6 | Real loopback HTTP through QfApiClient and DeviceListFetcher |
| `server/register/test-codex-registration.js` | 5 | Real registration HTTP handler with fake MeshCentral and HTTP adapter |
| `server/ext/test-codex-commerce.js` | 14 | Real license/order cores, temporary ledgers, activation, slots, expiry, stacking and persistence |
| `server/ext/test-codex-earn.js` | 6 | Real points core, clock and shared-device limits |
| `server/forum/test-codex-workflow.js` | 6 | Real forum HTTP handler, fake MeshCentral, first-post moderation and logout |
| `server/friends/support/test-codex-ai-channel.js` | 8 | Real AI channel with injected fake upstream; primary/backup, queue and error handling |
| `server/webapp/tests/codex-critical-flows.spec.mjs` | 10 | Real Chromium and hashed app assets; fake HTTP API contracts, blocked external requests |

Test helpers:

- `tests/service-fixture.cjs`: executes unchanged service source in a VM, exposes
  the existing main function only in that VM, provides fake MeshCentral replies,
  temporary config/data and loopback HTTP instead of TLS, blocks outbound HTTP,
  and closes servers/timers after each case. The unrelated feedback mail module
  is stubbed. This does not verify MeshCentral itself, TLS or SMTP.
- `server/webapp/tests/codex.playwright.config.mjs`: collects browser specs only
  (Node unit files are a separate runner), uses headless Chromium, disables
  retries and writes Playwright runner artifacts under `/tmp` by default.
- `tests/run-codex-coverage.sh`: explicit entry point; fails on missing tools or
  failed assertions. It does not install packages or skip unavailable platforms.

For baseline verification, run the existing Windows `node test/run-all.js`,
Android `flutter test`, web `node --test unit/*.test.mjs` and browser specs with
`npx playwright test --config=codex.playwright.config.mjs`. Existing DOM suites
also need `jsdom` installed locally (`npm install --no-save --no-package-lock
--ignore-scripts jsdom` in `server/webapp/tests`); standalone chat needs its own
`npm ci --ignore-scripts`. For Windows DOM tests set `NODE_PATH` to the absolute
web test `node_modules` directory. These are local test dependency repairs only;
no package manifest or lock file is changed by this branch.

Passing these tests does not establish a real Windows desktop/Android device,
cross-device video/input, installer build/signing or production deployment.
Pro, dual-balance and invitation campaign implementations are absent from this
base; tests cannot establish behavior for them. Detailed baseline failures,
coverage gaps and observations are recorded in the delivery ZIP's `REPORT.md`.

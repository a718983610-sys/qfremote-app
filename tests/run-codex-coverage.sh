#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# QFR-300: run every newly added case. Missing tooling or a failed assertion is
# an error; there is no automatic skip. Install prerequisites documented nearby.
node --test --test-reporter=tap \
  windows/test/codex-workflow-test.js \
  server/register/test-codex-registration.js \
  server/ext/test-codex-commerce.js \
  server/ext/test-codex-earn.js \
  server/forum/test-codex-workflow.js \
  server/friends/support/test-codex-ai-channel.js

(cd android-app && "${FLUTTER_BIN:-flutter}" test --no-pub \
  test/codex_license_http_test.dart \
  test/data/services/codex_device_http_test.dart)

(cd server/webapp/tests && npx --no-install playwright test \
  --config=codex.playwright.config.mjs codex-critical-flows.spec.mjs \
  --workers=1 --reporter=line)

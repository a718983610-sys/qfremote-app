#!/usr/bin/env bash
set -euo pipefail
audit_root="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
cd "$audit_root"
if [ -z "$(printenv GROWTH_DART || true)" ]; then export GROWTH_DART=dart; fi
node --test --test-reporter=tap --test-timeout=30000 \
  server/ext/test-growth-*.cjs \
  ops/codex-growth-audit-20261230/scenarios.cjs \
  ops/codex-growth-audit-20261230/http-admission.cjs \
  ops/codex-growth-audit-20261230/persistence.cjs \
  ops/codex-growth-audit-20261230/frozen-boundaries.cjs

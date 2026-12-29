#!/usr/bin/env bash
set -euo pipefail
repository=$(git rev-parse --show-toplevel)
cd "$repository"
export QFEXT_ACCOUNT_DELETE_EXECUTE=''
export QFEXT_SOCIAL_DELETE=''
export NODE_PATH="$repository/server/friends/chat/node_modules"
node --test --test-reporter=tap --test-timeout=30000 \
  server/ext/test-deletion-*.cjs \
  ops/codex-delete-audit-20261229/test-*.cjs

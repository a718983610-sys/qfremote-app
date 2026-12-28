#!/usr/bin/env bash
# Offline fixture regression: never install clients or access system clipboard or a real endpoint.
set -euo pipefail
root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
[[ $# == 1 && $1 == /* ]] || { echo 'Supply a new absolute directory for receipt logs.' >&2; exit 2; }
out=$1
[[ $(git -C "$root" status --porcelain --untracked-files=no) == '' ]] ||
  { echo 'Commit tracked changes before recording revision evidence.' >&2; exit 2; }
mkdir -- "$out"
commit="$(git -C "$root" rev-parse --verify 'HEAD^{commit}')"
printf '%s\n' "$commit" > "$out/REVISION.txt"
printf 'scope=offline-fixtures-only\nreal_injection=NOT_RUN\n' > "$out/summary.txt"
cd "$root"
failed=0
lane(){
  local name=$1; shift
  if "$@" > "$out/$name.log" 2>&1; then
    printf '%s=PASS\n' "$name" | tee -a "$out/summary.txt"
  else
    printf '%s=NOT_PASS\n' "$name" | tee -a "$out/summary.txt"
    failed=1
  fi
}
windows(){
  node --test --test-reporter=tap windows/test/product-controller-test.js windows/test/product-touch5.test.cjs
}
web(){
  node --test --test-reporter=tap server/webapp/tests/touch5-{client,paste-busy}.test.cjs || return
  node server/webapp/tests/clipboard-lifecycle-browser.cjs
}
android(){
  (cd android-app && "${QFR_OFFLINE_FLUTTER:-flutter}" test --no-pub --reporter expanded \
      test/qfr_native_touch_surface_scope_test.dart test/qf_native_touch5_test.dart test/qf_native_touch_revocation_test.dart)
}
apple(){
  local swift
  swift=${SWIFTC:-$(command -v swiftc || true)}
  [[ -n "$swift" ]] || { echo 'Swift compiler missing'; return 2; }
  python3 AppleApp/Distribution/test_touch_receipt_lifecycle.py "$swift" || return
  python3 AppleApp/Distribution/test_touch_scope_presentation.py AppleApp/Sources/RemotePanel.swift "$swift"
}
lane Windows windows
lane Web web
lane Android android
lane Apple apple
if [[ $(git rev-parse HEAD) != "$commit" || -n $(git status --porcelain --untracked-files=no) ]]; then
  printf 'checkout=CHANGED_DURING_RUN\n' | tee -a "$out/summary.txt"
  failed=1
fi
(cd "$out"; sha256sum REVISION.txt summary.txt ./*.log > MANIFEST.sha256)
exit "$failed"

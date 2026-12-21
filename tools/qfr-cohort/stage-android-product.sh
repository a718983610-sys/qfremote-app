#!/usr/bin/env bash
# Stage native QFCore sources only. This does not sign or build an APK.
set -euo pipefail
out=${1:?Supply a new absolute staging directory}
[[ "$out" = /* && ! -e "$out" && ! -L "$out" ]] || { echo 'Stage must be new and absolute' >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
cd "$repo"
revision=$(git rev-parse --verify 'HEAD^{commit}')
profile=tools/qfr-cohort/android-product
manifest=$(git show "$revision:$profile/files.txt")
mapfile -t files <<< "$manifest"
(("${#files[@]}" > 0))
declare -A pinned_paths=()
for i in "${!files[@]}"; do
  member=${files[$i]}
  [[ $member =~ ^[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)*$ &&
     "/$member/" != *"/../"* && "/$member/" != *"/./"* &&
     ! ${pinned_paths[$member]+listed} ]] || { echo 'Unexpected or duplicate Android staging path' >&2; exit 2; }
  pinned_paths[$member]=1
  files[$i]="android-app/$member"
  row=$(git --literal-pathspecs ls-tree "$revision" -- "${files[$i]}")
  [[ ${row%%$'\t'*} =~ ^100(644|755)\ blob\ [0-9a-f]{40}$ &&
     ${row#*$'\t'} = "${files[$i]}" ]] || {
    echo 'Android staging requires exact committed regular files' >&2; exit 2;
  }
done
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git --literal-pathspecs archive "$revision" -- "${files[@]}" | tar -xf - -C "$tmp"
for f in pubspec.yaml pubspec.lock; do git show "$revision:$profile/$f" > "$tmp/android-app/$f"; done
node - "$tmp/android-app/pubspec.yaml" <(git show "$revision:version.json") <<'JS'
const fs = require('node:fs');
const profile = fs.readFileSync(process.argv[2], 'utf8');
const version = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
if (profile.match(/^version: (.+)$/m)?.[1] !== `${version.version}+${version.build}`) process.exit(1);
JS
test ! -e "$tmp/android-app/android/key.properties"
printf '%s\n' "$revision" > "$tmp/android-app/SOURCE-REVISION.txt"
# A clean staged tree and a passing build prove neither the product wiring
# nor a restore on a verified host. Record this distinction in CI artifacts.
node - "$tmp/android-app" "$revision" <<'JS'
const { lstatSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [stage, revision] = process.argv.slice(2);
const expected = [
  'lib/app/session/qf_readonly_foreground.dart',
  'lib/app/session/qf_readonly_lifecycle.dart',
];
const missing = expected.filter(file => !lstatSync(join(stage, file), {
  throwIfNoEntry: false,
})?.isFile());
const receipt = {
  schema: 'qfr.android.readonly-restore-stage.v1',
  scope: 'standalone-foreground-helper-pair',
  revision,
  sources: missing.length ? 'incomplete' : 'present',
  missing,
  product_restore_verified: false,
  reason: missing.length ? 'RESTORE_SOURCE_MISSING' : 'PRODUCT_WIRING_UNVERIFIED',
};
writeFileSync(join(stage, 'readonly-restore-status.json'),
  JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
JS
mkdir -- "$out"
cp -a "$tmp/android-app/." "$out/"

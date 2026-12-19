#!/usr/bin/env bash
# Stage native QFCore sources only. This does not sign or build an APK.
set -euo pipefail
out=${1:?Supply a new absolute staging directory}
[[ "$out" = /* && ! -e "$out" && ! -L "$out" ]] || { echo 'Stage must be new and absolute' >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
cd "$repo"
revision=$(git rev-parse --verify 'HEAD^{commit}')
profile=tools/qfr-cohort/android-product
mapfile -t files < <(git show "$revision:$profile/files.txt")
(("${#files[@]}" > 0))
for i in "${!files[@]}"; do files[$i]="android-app/${files[$i]}"; done
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git archive "$revision" -- "${files[@]}" | tar -xf - -C "$tmp"
for f in pubspec.yaml pubspec.lock; do git show "$revision:$profile/$f" > "$tmp/android-app/$f"; done
node - "$tmp/android-app/pubspec.yaml" <(git show "$revision:version.json") <<'JS'
const fs = require('node:fs');
const profile = fs.readFileSync(process.argv[2], 'utf8');
const version = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
if (profile.match(/^version: (.+)$/m)?.[1] !== `${version.version}+${version.build}`) process.exit(1);
JS
test ! -e "$tmp/android-app/android/key.properties"
printf '%s\n' "$revision" > "$tmp/android-app/SOURCE-REVISION.txt"
mkdir -- "$out"
cp -a "$tmp/android-app/." "$out/"

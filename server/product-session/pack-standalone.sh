#!/usr/bin/env bash
set -euo pipefail

out=${1:?Supply an absolute output directory}
[[ $out = /* ]] || { echo 'Output directory must be absolute' >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
stage="$temp/stage"
mkdir -p "$stage" "$out"
# Read from the exact committed tree; no ignored files, in-progress edits or machine settings.
git -C "$repo" ls-tree --name-only -r HEAD -- server/product-session |
  grep -E '^server/product-session/[^/]+\.cjs$' |
  grep -Ev '/test-|\.test\.cjs$' > "$temp/paths"
printf '%s\n' server/product-session/standalone.test.cjs \
  server/product-session/qfremote-product-session.service \
  server/product-session/STANDALONE.zh-Hans.md server/ext/qfremote-ext.service >> "$temp/paths"
mapfile -t paths < "$temp/paths"
git -C "$repo" archive HEAD -- "${paths[@]}" | tar -xf - -C "$stage"
git -C "$repo" rev-parse HEAD > "$stage/COMMIT.txt"
git -C "$repo" rev-parse HEAD^{tree} > "$stage/TREE.txt"
cp "$stage/server/product-session/STANDALONE.zh-Hans.md" "$stage/README.zh-CN.md"
zipname=QFRemote-Server-3.0.0-independent.zip
(
  cd "$stage"
  find . -type f ! -name MANIFEST.sha256 -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > "$temp/MANIFEST.sha256"
  cp "$temp/MANIFEST.sha256" .
  zip -q -r "$temp/$zipname" .
)
mkdir "$temp/unpacked" "$temp/home"
unzip -t "$temp/$zipname"
unzip -q "$temp/$zipname" -d "$temp/unpacked"
(
  cd "$temp/unpacked"
  sha256sum -c MANIFEST.sha256
  env -i PATH="$PATH" HOME="$temp/home" node --test server/product-session/standalone.test.cjs
)
mv -- "$temp/$zipname" "$out/$zipname"
(cd "$out"; sha256sum "$zipname" > ARCHIVE.sha256)

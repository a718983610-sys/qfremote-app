#!/usr/bin/env bash
set -euo pipefail

out=${1:?Supply an absolute output directory}
[[ $out = /* ]] || { echo 'Output directory must be absolute' >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse --verify 'HEAD^{commit}')
tree=$(git -C "$repo" rev-parse --verify "${commit}^{tree}")
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
stage="$temp/stage"
mkdir -p "$stage" "$out"
# Read from the exact committed tree; no ignored files, in-progress edits or machine settings.
git -C "$repo" show "$commit:tools/qfr-cohort/server-runtime-files.txt" > "$temp/paths"
mapfile -t paths < "$temp/paths"
(("${#paths[@]}" > 0))
for member in "${paths[@]}"; do
  [[ $member =~ ^server/product-session/[a-zA-Z0-9.-]+$ ]] || {
    echo 'Unexpected standalone server manifest path' >&2; exit 2;
  }
done
git -C "$repo" archive "$commit" -- "${paths[@]}" | tar -xf - -C "$stage"
printf '%s\n' "$commit" > "$stage/COMMIT.txt"
printf '%s\n' "$tree" > "$stage/TREE.txt"
cp "$stage/server/product-session/STANDALONE.zh-Hans.md" "$stage/README.zh-CN.md"
zipname=QFRemote-Server-3.0.0-independent.zip
(
  cd "$stage"
  find . -type f ! -name MANIFEST.sha256 -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > "$temp/MANIFEST.sha256"
  cp "$temp/MANIFEST.sha256" .
  # Archive regular files in a stable order, without host-specific ZIP extras.
  # The payload is source, docs and service units; none needs an execute bit.
  find . -type f -exec chmod 0644 {} +
  find . -type f -exec touch -d '2000-01-01 00:00:00 UTC' {} +
  find . -type f -print | LC_ALL=C sort | TZ=UTC LC_ALL=C zip -q -X -6 "$temp/$zipname" -@
)
mkdir "$temp/unpacked" "$temp/home"
unzip -t "$temp/$zipname"
git -C "$repo" show "$commit:tools/qfr-cohort/check-standalone-service-member.py" > "$temp/service-member-check.py"
python3 "$temp/service-member-check.py" "$temp/$zipname" --manifest "$temp/paths"
unzip -q "$temp/$zipname" -d "$temp/unpacked"
(
  cd "$temp/unpacked"
  sha256sum -c MANIFEST.sha256
  env -i PATH="$PATH" HOME="$temp/home" node --test server/product-session/standalone.test.cjs server/product-session/signed-web-package.test.cjs server/product-session/feedback-http.test.cjs
)
mv -- "$temp/$zipname" "$out/$zipname"
(cd "$out"; sha256sum "$zipname" > ARCHIVE.sha256)

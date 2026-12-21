#!/usr/bin/env bash
set -euo pipefail

out=${1:?Supply an absolute output directory}
[[ $out = /* ]] || { echo 'Output directory must be absolute' >&2; exit 2; }
if [[ $# != 1 && ( $# != 3 || ${2:-} != --expected-revision || ! ${3:-} =~ ^[a-f0-9]{40}$ ) ]]; then
  echo 'Usage: pack-standalone.sh /absolute/output [--expected-revision COMMIT]' >&2
  exit 2
fi
repo=$(git rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse --verify 'HEAD^{commit}')
if [[ $# == 3 && $3 != "$commit" ]]; then
  echo 'Expected standalone revision does not match checkout HEAD' >&2
  exit 2
fi
tree=$(git -C "$repo" rev-parse --verify "${commit}^{tree}")
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
stage="$temp/stage"
mkdir -p "$stage/server/product-session"
# Read from the exact committed tree; no ignored files, in-progress edits or machine settings.
git -C "$repo" show "$commit:tools/qfr-cohort/server-runtime-files.txt" > "$temp/paths"
mapfile -t paths < "$temp/paths"
(("${#paths[@]}" > 0))
declare -A seen=()
for member in "${paths[@]}"; do
  [[ $member =~ ^server/product-session/[a-zA-Z0-9][a-zA-Z0-9.-]+$ &&
     ! ${seen[$member]+found} ]] || {
    echo 'Unexpected or duplicate standalone server manifest path' >&2; exit 2;
  }
  seen[$member]=1
  row=$(git -C "$repo" --literal-pathspecs ls-tree "$commit" -- "$member")
  [[ ${row#*$'\t'} == "$member" &&
     ${row%%$'\t'*} =~ ^100(644|755)\ blob\ ([a-f0-9]{40})$ ]] || {
    echo 'Standalone staging requires an exact committed regular file' >&2; exit 2;
  }
  # Read committed bytes directly, independent of archive export attributes.
  git -C "$repo" cat-file blob "${BASH_REMATCH[2]}" > "$stage/$member"
done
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
mkdir -p -- "$out"
mv -- "$temp/$zipname" "$out/$zipname"
(cd "$out"; sha256sum "$zipname" > ARCHIVE.sha256)

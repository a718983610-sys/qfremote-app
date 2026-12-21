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
zipname=QFRemote-Server-3.0.0-independent.zip
if [[ -e "$out/$zipname" || -L "$out/$zipname" || -e "$out/ARCHIVE.sha256" || -L "$out/ARCHIVE.sha256" ]]; then
  echo 'Standalone candidate output already exists; left unchanged' >&2
  exit 2
fi
temp=$(mktemp -d)
publish=
trap 'if [[ -n $publish ]]; then rm -rf -- "$publish"; fi; rm -rf -- "$temp"' EXIT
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
# Prepare both sorted bytes and the receipt before exposing either file.
publish=$(mktemp -d "$out/.qfr-server-XXXXXXXX")
cp -- "$temp/$zipname" "$publish/$zipname"
(cd "$publish"; sha256sum "$zipname" > ARCHIVE.sha256)
ln -T -- "$publish/$zipname" "$out/$zipname"
if ! ln -T -- "$publish/ARCHIVE.sha256" "$out/ARCHIVE.sha256"; then
  # Roll back only this invocation's archive, never a pre-existing artifact.
  if [[ "$out/$zipname" -ef "$publish/$zipname" ]]; then rm -- "$out/$zipname"; fi
  echo 'Standalone checksum receipt was not published' >&2
  exit 2
fi

#!/usr/bin/env bash
# Only publish a local file after all independent package checks have run.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
export PYTHONDONTWRITEBYTECODE=1 CSC_IDENTITY_AUTO_DISCOVERY=false
if [[ -n ${WIN_CSC_LINK:-} || -n ${CSC_LINK:-} ]]; then
  echo "Unsigned build requires a signing-free environment" >&2
  exit 2
fi
revision=$(git rev-parse HEAD)
git diff --quiet HEAD -- windows tools/win-package-check || { echo 'Uncommitted build inputs' >&2; exit 1; }
temp=$(mktemp -d)
trap 'rm -r -- "$temp"' EXIT
gate="$root/tools/win-package-check"
python3 "$gate/check_qfcore_source_inputs.py" --revision "$revision" | tee "$temp/inputs.json"
plugins=$(realpath "${1:?supply directory for the x64-unicode nsis7z.dll}")
version=$(node -p "require('./windows/package.json').version")
name="QFRemote-Setup-v$version.exe"
bash windows/tools/build-qfcore-win-unpacked.sh "$temp/payload"
python3 windows/tools/gen_file_manifest.py --payload "$temp/payload/win-unpacked"
(
  cd "$temp/payload/win-unpacked"
  7z a -t7z -ms=off -mf=BCJ -m0=LZMA2:d=1m "$temp/app.7z" .
  7z t "$temp/app.7z"
)
sh windows/tools/build-installer.sh --plugins-dir "$plugins" --app-7z "$temp/app.7z" \
  --staging-dir "$temp/staging" --out-dir "$temp/out" --keep-staging
python3 "$gate/check_win_package.py" "$temp/out/$name" --json --out "$temp/profile.json"
python3 "$gate/check_qfcore_companions.py" "$temp/out/$name" --input-receipt "$temp/inputs.json" \
  --revision "$revision" | tee "$temp/companions.log"
target="$root/windows/dist/unsigned-$revision"
mkdir -p "$root/windows/dist"
mkdir "$target"
cp "$temp/inputs.json" "$temp/profile.json" "$temp/companions.log" "$temp/out/$name" "$target/"
sha256sum "$target/$name"

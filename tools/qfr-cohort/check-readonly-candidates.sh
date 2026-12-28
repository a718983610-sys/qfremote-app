#!/usr/bin/env bash
# Local packaging regression only. No deployment, signing, or trusted credentials.
set -euo pipefail
root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
commit="$(git -C "$root" rev-parse --verify 'HEAD^{commit}')"
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
repo="$temp/source"
git clone -q --no-checkout --shared "$root" "$repo"
git -C "$repo" checkout -q --detach "$commit"
verifier="$repo/tools/qfr-cohort/verify-readonly-pair.py"
server=QFRemote-Server-3.0.0-independent.zip
digest() { sha256sum "$1" | cut -d' ' -f1; }
require_reject() {
    local expected=$1 log="$temp/reject.log"
    shift
    if "$@" >"$log" 2>&1; then
        printf 'Unexpected success: %s\n' "$expected" >&2
        return 1
    fi
    grep -F "$expected" "$log"
}
build() (
    umask "$1"
    export TZ="$2" LC_ALL=C
    out=$3
    mkdir "$out"
    cd "$repo"
    python3 tools/qfr-cohort/build-readonly-web-zip.py "$out/web.zip"
    bash server/product-session/pack-standalone.sh "$out" --expected-revision "$commit" > "$out/server-build.log"
)
build 022 UTC "$temp/a"
sleep 2
build 077 Asia/Shanghai "$temp/b"
cmp "$temp/a/web.zip" "$temp/b/web.zip"
cmp "$temp/a/$server" "$temp/b/$server"
printf 'PASS: Web and server repeated archive bytes match\n'
w="$temp/a/web.zip"; s="$temp/b/$server"
args=(--repo "$repo" --commit "$commit" --web "$w" --server "$s")
python3 "$verifier" "${args[@]}" --web-sha "$(digest "$w")" --server-sha "$(digest "$s")"
require_reject 'outer SHA mismatch' python3 "$verifier" "${args[@]}" --web-sha "$(digest "$s")" --server-sha "$(digest "$s")"
# A self-consistent archive manifest is not authorization to change Web bytes.
python3 - "$w" "$temp/edited-web.zip" "$temp/ambiguous-web.zip" <<'PYFIX'
from hashlib import sha256
import sys
from zipfile import ZipFile
source, output, ambiguous = sys.argv[1:]
with ZipFile(source) as original:
    files = {name: original.read(name) for name in original.namelist() if name != "MANIFEST.sha256"}

def montage(path, entries):
    manifest = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(entries.items()))
    with ZipFile(path, "w") as changed:
        for name, data in entries.items():
            changed.writestr(name, data)
        changed.writestr("MANIFEST.sha256", manifest)

markup = dict(files)
markup["web/index.html"] += b"\n<!-- unrelated review fixture -->\n"
montage(output, markup)
metadata = files["BUILD-COHORT.json"]
assert metadata.lstrip().startswith(b"{")
files["BUILD-COHORT.json"] = metadata.replace(b"{", b'{"build":29999,', 1)
montage(ambiguous, files)
PYFIX
require_reject 'web: source bytes mismatch: web/index.html' python3 "$verifier" "${args[@]}" \
    --web "$temp/edited-web.zip" --web-sha "$(digest "$temp/edited-web.zip")" --server-sha "$(digest "$s")"
require_reject 'duplicate cohort metadata field' python3 "$verifier" "${args[@]}" \
    --web "$temp/ambiguous-web.zip" --web-sha "$(digest "$temp/ambiguous-web.zip")" --server-sha "$(digest "$s")"
printf '\n<!-- checkout-only fixture -->\n' >> "$repo/server/webapp/index.html"
require_reject 'runtime input differs from cohort revision: server/webapp/index.html' \
    python3 "$repo/tools/qfr-cohort/build-readonly-web-zip.py" "$temp/dirty.zip"
test ! -e "$temp/dirty.zip"
printf 'PASS: checks left the input checkout untouched; no artifacts promoted\n'

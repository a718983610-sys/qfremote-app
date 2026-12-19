"""Build a strictly allow-listed static QA package, not a deployment."""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
import json
import re
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
web = root / "server/webapp"
commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
if not re.fullmatch("[a-f0-9]{40}", commit):
    raise ValueError("unexpected cohort revision")


def pinned(path):
    relative = path.relative_to(root).as_posix()
    try:
        git_bytes = subprocess.check_output(
            ["git", "-C", str(root), "cat-file", "blob", f"{commit}:{relative}"],
            stderr=subprocess.PIPE,
        )
    except subprocess.CalledProcessError as exc:
        raise ValueError(f"runtime input not tracked at cohort revision: {relative}") from exc
    live_bytes = path.read_bytes()
    if live_bytes != git_bytes:
        raise ValueError(f"runtime input differs from cohort revision: {relative}")
    return live_bytes


pinned(root / "tools/qfr-cohort/build-readonly-web-zip.py")
names = pinned(root / "tools/qfr-cohort/web-runtime-files.txt").decode().splitlines()
app = json.loads(pinned(web / "ASSETS.json"))["files"]["app.js"]
if not isinstance(app, str) or not re.fullmatch(r"app-[a-f0-9]{8}\.js", app):
    raise ValueError("invalid app runtime filename")
if names.count("@app.js") != 1:
    raise ValueError("app runtime placeholder must occur exactly once")
names = [app if name == "@app.js" else name for name in names]
files = {}
for name in names:
    p = PurePosixPath(name)
    if name in files or p.is_absolute() or ".." in p.parts:
        raise ValueError("unsafe static path")
    f = web / name
    if not f.is_file() or not f.resolve().is_relative_to(web.resolve()):
        raise ValueError("missing runtime file")
    files[name] = pinned(f)
assert len(files) == 30
for name in json.loads(files["ASSETS.json"])["files"].values():
    m = re.search(r"-([a-f0-9]{8})\.[^.]+$", name)
    assert m and sha256(files[name]).hexdigest()[:8] == m[1]
app_scripts = re.findall(rb'<script\s+src="(app-[a-f0-9]{8}\.js)"\s*>', files["index.html"])
if app_scripts != [app.encode()]:
    raise ValueError("index.html app script does not match ASSETS.json")
assert b'data-qfr-session-engine="qfcore"' in files["index.html"]
assert b'data-qfr-readonly-view="view-v1"' in files["index.html"]
v = json.loads(pinned(root / "version.json"))
if (v["version"], v["build"]) != ("3.0.0", 30000):
    raise ValueError("unexpected cohort")
files = {"web/"+n: data for n,data in files.items()}
files["BUILD-COHORT.json"] = (json.dumps({"revision":commit,"version":v["version"],"build":v["build"],"role":"readonly-lab-static"},sort_keys=True)+"\n").encode()
manifest = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(files.items()))
files["MANIFEST.sha256"] = manifest.encode()
with ZipFile(sys.argv[1], "x") as z:
    for name, value in sorted(files.items()):
        info = ZipInfo(name, date_time=(2000, 1, 1, 0, 0, 0))
        info.create_system = 3  # Unix archive metadata, independent of the builder.
        info.external_attr = 0o100644 << 16
        z.writestr(info, value, compress_type=ZIP_DEFLATED, compresslevel=6)

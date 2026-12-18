"""Build a strictly allow-listed static QA package, not a deployment."""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZIP_DEFLATED
from hashlib import sha256
import json
import re
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
web = root / "server/webapp"
names = (Path(__file__).parent / "web-runtime-files.txt").read_text().splitlines()
files = {}
for name in names:
    p = PurePosixPath(name)
    if name in files or p.is_absolute() or ".." in p.parts:
        raise ValueError("unsafe static path")
    f = web / name
    if not f.is_file() or not f.resolve().is_relative_to(web.resolve()):
        raise ValueError("missing runtime file")
    files[name] = f.read_bytes()
assert len(files) == 30
for name in json.loads(files["ASSETS.json"])["files"].values():
    m = re.search(r"-([a-f0-9]{8})\.[^.]+$", name)
    assert m and sha256(files[name]).hexdigest()[:8] == m[1]
assert b'data-qfr-session-engine="qfcore"' in files["index.html"]
assert b'data-qfr-readonly-view="view-v1"' in files["index.html"]
v = json.loads((root / "version.json").read_text())
commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
if (v["version"], v["build"]) != ("3.0.0", 30000) or not re.fullmatch("[a-f0-9]{40}", commit):
    raise ValueError("unexpected cohort")
files = {"web/"+n: data for n,data in files.items()}
files["BUILD-COHORT.json"] = (json.dumps({"revision":commit,"version":v["version"],"build":v["build"],"role":"readonly-lab-static"},sort_keys=True)+"\n").encode()
manifest = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(files.items()))
with ZipFile(sys.argv[1], "x", compression=ZIP_DEFLATED) as z:
    for name,value in sorted(files.items()):
        z.writestr(name,value)
    z.writestr("MANIFEST.sha256",manifest)

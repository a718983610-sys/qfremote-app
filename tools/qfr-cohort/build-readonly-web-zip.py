"""Build a strictly allow-listed static QA package, not a deployment."""
from pathlib import Path, PurePosixPath
from argparse import ArgumentParser
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
import json
import re
import subprocess
import sys

parser = ArgumentParser(description=__doc__)
parser.add_argument("output")
parser.add_argument("--expected-revision", help="Require this commit at the checkout HEAD.")
parser.add_argument("--require-no-mc", action="store_true", help="compatibility flag; the legacy transport scan always runs")
args = parser.parse_args()

root = Path(__file__).resolve().parents[2]
web = root / "server/webapp"
commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
if not re.fullmatch("[a-f0-9]{40}", commit):
    raise ValueError("unexpected cohort revision")
if args.expected_revision is not None and args.expected_revision != commit:
    raise ValueError("expected revision does not match checkout HEAD")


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
assets = json.loads(pinned(web / "ASSETS.json"))["files"]
app = assets["app.js"]
if not isinstance(app, str) or not re.fullmatch(r"app-[a-f0-9]{8}\.js", app):
    raise ValueError("invalid app runtime filename")
if names.count("@app.js") != 1:
    raise ValueError("app runtime placeholder must occur exactly once")
names = [assets[name[1:]] if name.startswith("@") else name for name in names]
files = {}
for name in names:
    p = PurePosixPath(name)
    if name in files or p.is_absolute() or ".." in p.parts:
        raise ValueError("unsafe static path")
    f = web / name
    if not f.is_file() or not f.resolve().is_relative_to(web.resolve()):
        raise ValueError("missing runtime file")
    files[name] = pinned(f)
if len(files) != 30:
    raise ValueError("unexpected read-only runtime file count")
from importlib.util import spec_from_file_location, module_from_spec
import os
policy_path = root / "tools/qfr-cohort/check-public-contact-policy.py"
pinned(policy_path)
policy_spec = spec_from_file_location("public_contact_policy", policy_path)
policy = module_from_spec(policy_spec)
policy_spec.loader.exec_module(policy)
if policy.findings(files, os.environ.get("QFR_PRIVATE_CONTACT_MARKERS", "").splitlines()):
    raise ValueError("public contact policy rejected the candidate; no ZIP emitted")

for name in json.loads(files["ASSETS.json"])["files"].values():
    m = re.search(r"-([a-f0-9]{8})\.[^.]+$", name)
    if not m or name not in files or sha256(files[name]).hexdigest()[:8] != m[1]:
        raise ValueError("versioned asset fingerprint mismatch")
app_scripts = re.findall(rb'<script\s+src="(app-[a-f0-9]{8}\.js)"\s*>', files["index.html"])
if app_scripts != [app.encode()]:
    raise ValueError("index.html app script does not match ASSETS.json")
if (b'data-qfr-session-engine="qfcore"' not in files["index.html"] or
        b'data-qfr-readonly-view="view-v1"' not in files["index.html"]):
    raise ValueError("index.html does not declare the required QFCore read-only role")
# The independent service has no credential issuer. Label this emitted
# candidate without altering the shared site's committed HTML template.
role_attr = b'data-qfr-readonly-view="view-v1"'
html_tag = re.search(rb"<html\b[^>]*>",files["index.html"],re.I)
if (files["index.html"].count(role_attr) != 1 or not html_tag or role_attr not in html_tag[0]
        or b"data-qfr-login-authority" in files["index.html"].lower()):
    raise ValueError("ambiguous independent login authority marker")
files["index.html"] = files["index.html"].replace(role_attr, role_attr+b' data-qfr-login-authority="external-unwired"', 1)
v = json.loads(pinned(root / "version.json"))
if (v["version"], v["build"]) != ("3.0.0", 30000):
    raise ValueError("unexpected cohort")
files = {"web/"+n: data for n,data in files.items()}
files["BUILD-COHORT.json"] = (json.dumps({"revision":commit,"version":v["version"],"build":v["build"],"role":"readonly-lab-static"},sort_keys=True)+"\n").encode()
manifest = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(files.items()))
files["MANIFEST.sha256"] = manifest.encode()
def write_zip(output):
    with ZipFile(output, "x") as z:
        for name, value in sorted(files.items()):
            info = ZipInfo(name, date_time=(2000, 1, 1, 0, 0, 0))
            info.create_system = 3  # Unix archive metadata, independent of the builder.
            info.external_attr = 0o100644 << 16
            z.writestr(info, value, compress_type=ZIP_DEFLATED, compresslevel=6)

# Gate every output, including callers that predate the compatibility flag.
from tempfile import TemporaryDirectory
check = root / "tools/qfr-cohort/check-web-legacy-payload.py"
check_bytes = pinned(check)
output = Path(args.output)
# Keep the checked bytes on the destination filesystem. A single exclusive
# link publishes them without a second compression pass or a partial output.
with TemporaryDirectory(prefix=".qfr-web-", dir=output.parent) as temp:
    scan = Path(temp) / "check-web-legacy-payload.py"
    scan.write_bytes(check_bytes)
    probe = Path(temp) / "probe.zip"
    write_zip(probe)
    status = subprocess.run([sys.executable, str(scan), str(probe)]).returncode
    if status:
        raise SystemExit(status)
    try:
        os.link(probe, output)
    except FileExistsError:
        raise SystemExit("candidate output already exists; left unchanged")

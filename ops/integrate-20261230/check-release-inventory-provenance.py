"""Read-only source/release metadata evidence gate, never builds or downloads software."""
import base64
import hashlib
import json
import re
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
RECORD = "ops/integrate-20261230/release-inventory-provenance-20261231.json"
CHECKER = "ops/integrate-20261230/check-release-inventory-provenance.py"
WORKFLOW = ".github/workflows/release-inventory-provenance-20261231.yml"
API = "https://api.github.com/repos/"
APP = "a718983610-sys/qfremote-app"
WEB = "a718983610-sys/qfremote-website"

def git(*args):
    return subprocess.check_output(["git", *args])

def require(cond, what):
    if not cond:
        raise SystemExit("EVIDENCE_INVALID " + what)

def read(ref, path):
    return git("show", f"{ref}:{path}")

def api_get(path):
    request = Request(API + path, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "qfremote-static-release-provenance",
    }, method="GET")
    try:
        with urlopen(request, timeout=20) as result:
            return result.status, json.load(result)
    except HTTPError as exc:
        return exc.code, None
    except URLError as exc:
        print("GITHUB_METADATA_ACCESS_BLOCKED " + str(exc.reason))
        return None, None

def public_release(record):
    return (isinstance(record, dict) and record.get("draft") is False
            and record.get("prerelease") is False
            and bool(record.get("published_at")))

def recipe_link(declared, latest, named_status, named_record):
    tag = "v" + declared
    return (public_release(latest) and latest.get("tag_name") == tag
            and named_status == 200 and public_release(named_record)
            and named_record.get("tag_name") == tag)

def self_test():
    ready = {"tag_name": "v2.4.4", "draft": False, "prerelease": False,
             "published_at": "2026-11-09T00:00:00Z"}
    prior = dict(ready, tag_name="v1.0.2")
    assert recipe_link("2.4.4", ready, 200, ready)
    assert not recipe_link("2.4.4", prior, 200, ready)
    assert not recipe_link("2.4.4", ready, 404, None)
    assert not recipe_link("2.4.4", ready, 200, dict(ready, prerelease=True))
    print("PROVENANCE_RULE_SELFTEST 4/4")

def blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode("ascii") + b"\x00" + raw).hexdigest()

def pinned_web_file(ref, path, expected_blob):
    status, obj = api_get(f"{WEB}/contents/{path}?ref={ref}")
    if status != 200:
        print(f"PINNED_WEBSITE_SOURCE_NOT_RETRIEVED {path} HTTP {status}")
        return None
    require(obj.get("encoding") == "base64", "website metadata encoding")
    raw = base64.b64decode(obj["content"])
    require(obj.get("sha") == expected_blob and blob(raw) == expected_blob,
            "website Git blob mismatch " + path)
    print("PINNED_WEBSITE_BLOB PASS " + path)
    return raw

self_test()
head = git("rev-parse", "HEAD").decode().strip()
print("HEAD=" + head)
print("BASE=" + BASE)
require(git("merge-base", BASE, head).decode().strip() == BASE, "candidate base")
changes = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head)
              .decode("utf-8").split("\x00")) - {""}
require(changes == {RECORD, CHECKER, WORKFLOW}, "audit-only changed path set")
print("AUDIT_ONLY_PATHS 3/3")

record = json.loads(read(head, RECORD))
require(record["app_base"] == BASE and record["website_repo"] == WEB, "capture scope")
metadata_paths = ("windows/package.json", "windows/build-info.json", "android-app/pubspec.yaml")
for path in metadata_paths + ("server/ext/license-core.js",):
    require(git("ls-tree", BASE, "--", path) == git("ls-tree", head, "--", path),
            "unexpected source identity change " + path)
print("SOURCE_AND_FROZEN_LICENSE_UNCHANGED PASS")
versions = [json.loads(read(head, path))["version"] for path in metadata_paths[:2]]
android = re.findall(rb"(?m)^version:\s*(\d+\.\d+\.\d+)(?:\+\d+)?\s*$",
                     read(head, metadata_paths[2]))
require(len(android) == 1, "unexpected Android manifest version")
versions.append(android[0].decode("ascii"))
require(len(set(versions)) == 1, "source versions disagree")
print(f"APP_SOURCE_VERSION_AGREEMENT 3/3 {versions[0]}")
print("APP_SOURCE_VERSION_IS_NOT_PUBLIC_RELEASE")

declared = record["website_declared_version"]
latest = record["github_releases_latest"]
named_status = record["named_tag_http_status"]["v" + declared]
print(f"CAPTURED_WEBSITE_DECLARED {declared} (Windows/Android)")
print(f"CAPTURED_GITHUB_LATEST {latest['tag_name']} id={latest['id']}")
print(f"CAPTURED_DECLARED_RELEASE_HTTP {named_status}")
print(f"CAPTURED_DEV_RELEASE_HTTP {record['named_tag_http_status']['v' + versions[0]]}")
print("CAPTURED_DOCUMENTED_CHANNEL_LINK " +
      ("PASS" if recipe_link(declared, latest, named_status, None) else "HOLD"))

web_ref = record["website_ref"]
web_readme = pinned_web_file(web_ref, "README.md", record["website_readme_blob"])
web_product = pinned_web_file(web_ref, "product.json", record["website_product_blob"])
if web_readme is None or web_product is None:
    print("FRESH_METADATA_UNVERIFIED")
    raise SystemExit(2)
require("新安装包传到 `qfremote-app` 仓库的 Releases".encode() in web_readme,
        "documented release recipe not established")
product = json.loads(web_product)
platforms = {k: v["version"] for k, v in product["platforms"].items()}
require(product["version"] == declared and platforms == record["website_platform_versions"],
        "website declaration differs from capture")
print(f"WEBSITE_REPO_DECLARATION {product['version']} platform_versions={platforms}")
print("WEBSITE_LIVE_DEPLOYMENT_BYTES NOT_TESTED")
la, live_latest = api_get(APP + "/releases/latest")
rs, live_declared = api_get(APP + "/releases/tags/v" + declared)
ds, live_dev = api_get(APP + "/releases/tags/v" + versions[0])
print(f"FRESH_GITHUB_LATEST_HTTP {la} tag={live_latest.get('tag_name') if live_latest else None}")
print(f"FRESH_DECLARED_RELEASE_HTTP {rs}")
print(f"FRESH_DEV_RELEASE_HTTP {ds}")
if la != 200 or rs not in (200, 404) or ds not in (200, 404):
    print("FRESH_METADATA_UNVERIFIED")
    raise SystemExit(2)
print("FORMAL_PACKAGE_SIGNATURE_OR_RUNTIME NOT_TESTED")
print("SEPARATE_DISTRIBUTION_CHANNEL NOT_INFERRED_FROM_GITHUB")
print("APPLE_OWNER_SCOPE_DEFERRED_3.0.1 NO_BUILD")
linked = recipe_link(declared, live_latest, rs, live_declared)
if ds == 200 and public_release(live_dev):
    print("DEVELOPMENT_RELEASE_METADATA_PRESENT_AUTHORIZATION_UNVERIFIED")
if not linked:
    print("DOCUMENTED_RELEASE_CHANNEL_PROVENANCE HOLD")
    raise SystemExit(2)
print("DOCUMENTED_RELEASE_CHANNEL_LINK_METADATA PASS")
print("NO_FORMAL_ACCEPTANCE_CLAIM")

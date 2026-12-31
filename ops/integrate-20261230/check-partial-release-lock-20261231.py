"""Static consistency audit. Reads only Git identity and historical GitHub metadata."""
import hashlib
import json
import re
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
APP = "a718983610-sys/qfremote-app"
SITE = "a718983610-sys/qfremote-website"
MANIFEST = "ops/integrate-20261230/partial-release-lock-manifest-20261231.json"
CHECKER = "ops/integrate-20261230/check-partial-release-lock-20261231.py"
WORKFLOW = ".github/workflows/partial-release-lock-20261231.yml"
API = "https://api.github.com/repos/"

def git(*args):
    return subprocess.check_output(["git", *args])

def git_text(*args):
    return git(*args).decode("ascii").strip()

def require(value, label):
    if not value:
        raise SystemExit("LOCK_RECORD_INCONSISTENT " + label)

def valid_sha(value):
    return isinstance(value, str) and bool(re.fullmatch("[0-9a-f]{40}", value))

def api_get(path):
    req = Request(API + path, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "qfremote-partial-lock-identity-audit",
    }, method="GET")
    try:
        with urlopen(req, timeout=20) as response:
            return json.load(response)
    except HTTPError as exc:
        raise SystemExit("GITHUB_METADATA_HOLD HTTP " + str(exc.code)) from None
    except URLError:
        raise SystemExit("GITHUB_METADATA_HOLD network access") from None

def blob(ref, path):
    return git_text("rev-parse", f"{ref}:{path}")

head = git_text("rev-parse", "HEAD")
print("HEAD=" + head)
print("BASE=" + BASE)
require(git_text("merge-base", BASE, head) == BASE, "base lineage")
changes = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head)
              .decode("utf-8").split("\x00")) - {""}
require(changes == {MANIFEST, CHECKER, WORKFLOW}, "audit-only changed paths")
print("AUDIT_ONLY_PATHS 3/3")
record = json.loads(git("show", f"{head}:{MANIFEST}"))
require(record["schema_version"] == 1 and record["record_kind"] == "identity_and_governance_only",
        "schema/scope")
require(record["disposition"] == "PARTIAL_IDENTITY_LOCK_HOLD", "disposition")
require(record["release_tree_sha"] is None and record["release_commit"] is None,
        "unverified full-release identity must remain unfilled")
require(record["product_acceptance"] == {"passed": 0, "total": 8}, "formal count")
require(len(record["claims"]) == 7 and not any(record["claims"].values()), "authorization claim")
scope = record["release_scope"]
require(scope["target_version"] == "3.0.0" and scope["targets"] == ["Windows", "Android", "Web"]
        and scope["apple_deferred_version"] == "3.0.1" and not scope["public_3_0_parent_reported"],
        "release scope")

base = record["source_base"]
require(base["repository"] == APP and base["head"] == BASE and base["ref"] == "main", "base identity")
require(git_text("rev-parse", BASE + "^{tree}") == base["tree"], "base tree")
references = record["historical_source_refs"]
require(len(references) == 2, "historic tree count")
for item in references:
    require(git_text("rev-parse", item["head"] + "^{tree}") == item["tree"], "historic tree identity")
print("PINNED_SOURCE_TREES 3/3")

pins = record["recovered_main_blobs"]
require(len(pins) == 11, "recovery pin count")
for path, pinned in sorted(pins.items()):
    require(blob(BASE, path) == pinned and blob(head, path) == pinned, "recovery blob " + path)
    require(git("ls-tree", BASE, "--", path) == git("ls-tree", head, "--", path),
            "recovery tree entry " + path)
    print("RECOVERY_FILE_UNCHANGED PASS " + path)
print("RECOVERED_FILES_UNCHANGED 11/11")
license_info = record["frozen_license"]
path = license_info["path"]
require(path == "server/ext/license-core.js", "frozen identity path")
require(license_info["current_disposition"] == "PRESERVE_EXACT", "frozen disposition")
require(blob(BASE, path) == license_info["blob"] and blob(head, path) == license_info["blob"],
        "frozen blob")
for ref in license_info["observed_equal_blob_refs"]:
    require(blob(ref, path) == license_info["blob"], "historic frozen blob")
raw = git("show", f"{head}:{path}")
digest = hashlib.sha256(raw).hexdigest()
require(len(raw) == license_info["bytes"] and digest == license_info["prior_evidence_expected_sha256"],
        "frozen bytes length/hash")
print(f"FROZEN_LICENSE_UNCHANGED PASS blob={license_info['blob']} bytes={len(raw)} sha256={digest}")
web_freeze = license_info["web_new_freeze"]
require(web_freeze["status"] == "HOLD" and all(web_freeze[k] is None
        for k in ("source_head", "blob", "sha256", "approved_scope")), "web freeze unresolved")
print("WEB_NEW_FREEZE HOLD identity/approval not supplied")

refs = {item["ref"]: item for item in record["candidate_refs"]}
require(len(refs) == len(record["candidate_refs"]) == 18, "unique candidate refs")
for ref, item in refs.items():
    require(item["repository"] == APP and item["disposition"] == "NOT_ADOPTED"
            and valid_sha(item["head"]), "candidate scope")
    require(git_text("cat-file", "-t", item["head"]) == "commit", "candidate commit object")
    require(git_text("rev-parse", "refs/remotes/origin/" + ref) == item["head"],
            "candidate head moved " + ref)
    print("UNADOPTED_CANDIDATE_PIN PASS " + ref + " " + item["head"])
print("CANDIDATE_REFS 18/18")

historic = record["historic_ci"]
require(len(historic) == len({x["run_id"] for x in historic}) == 12, "historic CI count")
for run in historic:
    require(run["head"] in {item["head"] for item in refs.values()}
            and not run["counts_as_formal_acceptance"], "historic CI scope")
    actual = api_get(APP + "/actions/runs/" + str(run["run_id"]))
    require(actual.get("head_sha") == run["head"] and actual.get("status") == run["status"]
            and actual.get("conclusion") == run["conclusion"], "historic CI receipt")
    print(f"HISTORIC_CI_METADATA PASS {run['run_id']} {run['conclusion']} {run['head']} (not formal)")
print("HISTORIC_CI_RECEIPTS 12/12")

items = record["seven_hard_items"]
require([item["id"] for item in items] == [f"H{i}" for i in range(1, 8)], "seven item identity")
for item in items:
    require(item["status"] == "HOLD" and item["missing_independent_evidence"] and
            set(item["candidate_refs"]) <= refs.keys(), "hard-item disposition")
    print("HARD_ITEM HOLD " + item["id"] + " " + item["name"])
print("SEVEN_HARD_ITEMS 7/7 HOLD")

web = record["web_release"]
require(web["status"] == "HOLD" and web["canonical_live_source_head"] is None
        and not web["official_live_parent_reported"]["verified_independently"]
        and not web["website_next_parent_reported"]["verified_independently"]
        and web["website_next_parent_reported"]["source_head"] is None
        and web["website_next_parent_reported"]["manifest_hash"] is None, "website unresolved scope")
for item in web["repository_refs"]:
    require(item["repository"] == SITE and valid_sha(item["head"]), "site repo pin")
    actual = api_get(SITE + "/git/commits/" + item["head"])
    require(actual.get("sha") == item["head"], "site immutable commit metadata")
    print("WEBSITE_REPOSITORY_PIN PASS " + item["ref"] + " " + item["head"])
require(len(web["repository_refs"]) == 3, "site repo ref count")
product_obj = api_get(SITE + "/contents/product.json?ref=" + web["repository_refs"][0]["head"])
require(product_obj.get("sha") == web["product_json_blob"], "site product metadata blob")
require(web["declared_repository_version"] == "2.4.4", "site repository version boundary")
print("WEBSITE_REPOSITORY_METADATA 3/3 + product blob PASS")
print("LIVE_WEBSITE_AND_UNPUSHED_TREE HOLD parent-report only")

require(len(record["governance_order"]) == 4, "governance-only ordering")
print("LOCK_RECORD_CONSISTENCY PASS (partial identity only)")
print("FULL_RELEASE_TREE HOLD")
print("FORMAL_ACCEPTANCE 0/8")
print("STATIC_ONLY no product execution/build, merge, deployment, signing or operational action")

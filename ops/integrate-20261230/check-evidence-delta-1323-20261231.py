"""Metadata-only review of a new candidate and historical artifact inventories."""
import hashlib
import json
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
NEW = "2f26e90dfa9a3ce80fca63c77e796135b043cc40"
PARENT = "770f35b4ab3e17eb966821bc57ce8ba3e61f47ce"
REPO = "a718983610-sys/qfremote-app"
RECORD = "ops/integrate-20261230/evidence-delta-1323-20261231.json"
CHECK = "ops/integrate-20261230/check-evidence-delta-1323-20261231.py"
WORKFLOW = ".github/workflows/evidence-delta-1323-20261231.yml"

def git(*args):
    return subprocess.check_output(["git", *args])

def gt(*args):
    return git(*args).decode("utf-8").strip()

def need(condition, label):
    if not condition:
        raise SystemExit("DELTA_EVIDENCE_INCONSISTENT " + label)

def api(path):
    req = Request(f"https://api.github.com/repos/{REPO}/" + path,
                  headers={"Accept": "application/vnd.github+json",
                           "User-Agent": "qfremote-source-artifact-metadata-audit"}, method="GET")
    try:
        with urlopen(req, timeout=20) as response:
            return json.load(response)
    except HTTPError as exc:
        raise SystemExit(f"METADATA_HOLD HTTP {exc.code}") from None
    except URLError:
        raise SystemExit("METADATA_HOLD network unavailable") from None

def license_identity(ref, record):
    path = "server/ext/license-core.js"
    raw = git("show", f"{ref}:{path}")
    return (gt("rev-parse", f"{ref}:{path}") == record["blob"]
            and len(raw) == record["bytes"]
            and hashlib.sha256(raw).hexdigest() == record["sha256"])

head = gt("rev-parse", "HEAD")
print("HEAD=" + head)
print("BASE=" + BASE)
need(gt("merge-base", BASE, head) == BASE, "audit-only base")
changed = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head)
              .decode("utf-8").split("\x00")) - {""}
need(changed == {RECORD, CHECK, WORKFLOW}, "audit files only")
print("AUDIT_ONLY_PATHS 3/3")
rec = json.loads(git("show", f"{head}:{RECORD}"))
need(rec["kind"] == "NON_OPERATIONAL_DELTA_EVIDENCE" and rec["main"] == BASE, "scope")
refs = rec["source_ref_observations"]
need(len(refs) == len({i["ref"] for i in refs}) == 7, "reference count")
for i in refs:
    need(gt("rev-parse", "refs/remotes/origin/" + i["ref"]) == i["head"],
         "source reference moved")
print("OBSERVED_SOURCE_HEADS 7/7")

item = rec["new_candidate"]
need(item["head"] == NEW and item["parent"] == PARENT and gt("rev-parse", NEW + "^") == PARENT
     and gt("rev-parse", NEW + "^{tree}") == item["tree"] and item["disposition"] == "UNADOPTED_HOLD",
     "new source identity")
for base, record in ((BASE, item["compare_to_main"]), (PARENT, item["compare_to_parent"])):
    left, right = map(int, gt("rev-list", "--left-right", "--count", base + "..." + NEW).split())
    need((left, right) == (record["behind"], record["ahead"])
         and gt("merge-base", base, NEW) == record["merge_base"], "candidate lineage")
    print(f"NEW_CANDIDATE_LINEAGE base={base[:8]} ahead={right} behind={left}")
parent_diff = [p for p in git("diff", "--name-only", "-z", "--no-renames", PARENT, NEW).split(b"\x00") if p]
need(len(parent_diff) == item["compare_to_parent"]["reported_files"] == 13,
     "direct parent path count")
print("NEW_CANDIDATE_DIRECT_PARENT_CHANGED_PATHS 13 (metadata only; content not inspected)")
need(license_identity(BASE, rec["current_frozen_license"]) and license_identity(head, rec["current_frozen_license"]),
     "current frozen bytes")
need(license_identity(NEW, item["license_candidate"]) and not item["license_candidate"]["new_freeze_approved"]
     and item["license_candidate"]["blob"] != rec["current_frozen_license"]["blob"], "candidate unadopted license identity")
print("CURRENT_FROZEN_LICENSE_UNCHANGED PASS")
print("NEW_CANDIDATE_LICENSE_IDENTITY PASS d4dbd22f prefix; NEW_FREEZE HOLD")
need(len(item["same_head_observed_ci"]) == 4 and all(x["count"] == 0 for x in item["same_head_observed_ci"]),
     "captured CI metadata")
runs = api(f"actions/runs?head_sha={NEW}&per_page=100")
need(all(x.get("head_sha") == NEW for x in runs.get("workflow_runs", [])), "exact head filter")
count = runs["total_count"]
print(f"FRESH_NEW_CANDIDATE_RUN_COUNT {count}")
need(count == 0, "new same-head run appeared; classify its evidence")

android = rec["android_artifact_evidence"]
need(len(android) == 3 and len({x["run_id"] for x in android}) == 3, "historical Android rows")
for row in android:
    if "version_manifest" in row:
        path = "android-app/pubspec.yaml"
        content = git("show", f"{row['head']}:{path}").decode()
        version = [x.split(":", 1)[1].strip() for x in content.splitlines() if x.startswith("version:")]
        need(version == [row["version_manifest"]] and
             gt("rev-parse", f"{row['head']}:{path}") == row["manifest_blob"], "Android manifest identity")
    run = api(f"actions/runs/{row['run_id']}")
    need(run.get("head_sha") == row["head"] and run.get("conclusion") == row["run_conclusion"]
         and not row["formal_acceptance"], "historical run association")
    inv = api(f"actions/runs/{row['run_id']}/artifacts?per_page=100")
    need(inv["total_count"] == row["artifact_count"] and len(inv["artifacts"]) == row["artifact_count"],
         "artifact inventory changed")
    for expected in row["artifact_metadata"]:
        match = [x for x in inv["artifacts"] if x.get("id") == expected["id"]]
        need(len(match) == 1, "historical archive id")
        x = match[0]
        need(x["size_in_bytes"] == expected["size_bytes"] and
             x.get("digest") == expected["archive_digest"] and
             x.get("expires_at") == expected["expires_at"] and
             x.get("expired") == expected["expired_at_observation"], "historical archive metadata")
    print(f"ANDROID_HISTORIC_ARTIFACT_COUNT run={row['run_id']} head={row['head']} count={row['artifact_count']} (metadata only)")
need(android[0]["version_manifest"] == "3.0.0+30001" and android[0]["artifact_count"] == 0
     and android[1]["version_manifest"] == "3.0.0+30000" and android[1]["artifact_count"] == 1,
     "different-head archive boundary")
print("ANDROID_30001_HISTORIC_ANALYSIS_ARTIFACTS 0; OLD_UNSIGNED_ARCHIVE_METADATA 1; NO_BINARY_DOWNLOAD")

un = rec["unresolved"]
need(all(x["status"] == "HOLD" for x in un.values()) and not un["stage_a"]["stage_b_authorized"]
     and un["stage_a"]["approved_current_frozen_head_original"] is None
     and un["stage_a"]["formal_same_head_artifact"] is None
     and un["dual44"]["new_fixed_head_A_raw"] is None and un["dual44"]["new_fixed_head_B_raw"] is None
     and un["F20"]["approved_original"] is None and un["U1_U8"]["approved_originals"] is None
     and un["G1_G9"]["approved_originals"] is None, "held original evidence")
print("STAGE_A/DUAL44/F20/U1_U8/G1_G9 HOLD")
need(rec["uploaded_original_lookup"]["matches"] == 0 and
     "范围" in rec["uploaded_original_lookup"]["meaning"], "bounded external lookup record")
print("UPLOADED_ORIGINAL_LOOKUP recorded (not searched by CI; not global absence)")
need(rec["execution"]["read_metadata_only"] and
     all(not v for k,v in rec["execution"].items() if k != "read_metadata_only")
     and rec["formal_acceptance"] == {"passed": 0, "total": 8}, "no product actions")
print("DELTA_EVIDENCE_RECORD PASS (identity/metadata only)")
print("FORMAL_ACCEPTANCE 0/8")
print("STATIC_ONLY no product/source-manual execution or reading, binary retrieval, merge, deploy or signing")

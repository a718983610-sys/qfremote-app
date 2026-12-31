"""Read-only governance decision matrix verification. No product code is executed."""
import hashlib
import json
import re
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
PRIOR = "4af16cc6ce3072c4838e4c31d481a5ce81243bf2"
REPO = "a718983610-sys/qfremote-app"
MATRIX = "ops/integrate-20261230/governance-decision-matrix-20261231.json"
CHECKER = "ops/integrate-20261230/check-governance-decision-matrix-20261231.py"
WORKFLOW = ".github/workflows/governance-decision-matrix-20261231.yml"
PRIOR_RECORD = "ops/integrate-20261230/partial-release-lock-manifest-20261231.json"

def git(*args):
    return subprocess.check_output(["git", *args])

def git_text(*args):
    return git(*args).decode("ascii").strip()

def need(value, label):
    if not value:
        raise SystemExit("MATRIX_INCONSISTENT " + label)

def blob(ref, path):
    return git_text("rev-parse", f"{ref}:{path}")

def sha(data):
    return hashlib.sha256(data).hexdigest()

def hex_digest(data):
    return isinstance(data, str) and bool(re.fullmatch("[0-9a-f]{64}", data))

def run_meta(run_id):
    req = Request(f"https://api.github.com/repos/{REPO}/actions/runs/{run_id}",
                  headers={"Accept": "application/vnd.github+json",
                           "User-Agent": "qfremote-governance-evidence"}, method="GET")
    try:
        with urlopen(req, timeout=20) as response:
            return json.load(response)
    except HTTPError as exc:
        raise SystemExit(f"HISTORIC_METADATA_HOLD HTTP {exc.code}") from None
    except URLError:
        raise SystemExit("HISTORIC_METADATA_HOLD network unavailable") from None

head = git_text("rev-parse", "HEAD")
print("HEAD=" + head)
print("BASE=" + BASE)
need(git_text("merge-base", BASE, head) == BASE, "base")
changed = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head)
              .decode("utf-8").split("\x00")) - {""}
need(changed == {MATRIX, CHECKER, WORKFLOW}, "audit-only diff")
print("AUDIT_ONLY_PATHS 3/3")

data = json.loads(git("show", f"{head}:{MATRIX}"))
prior = json.loads(git("show", f"{PRIOR}:{PRIOR_RECORD}"))
need(data["base"] == BASE and data["prior_partial_lock"] == PRIOR, "prior identity")
need(data["record_kind"] == "NON_OPERATIONAL_GOVERNANCE_EVIDENCE", "record kind")
need(data["scope"]["formal_acceptance"] == {"passed": 0, "total": 8}, "formal count")
need(len(data["execution_authority"]) == 10 and not any(data["execution_authority"].values()),
     "no operational authorization")
print("OPERATIONAL_AUTHORIZATIONS_DISABLED 10/10")
need(len(prior["recovered_main_blobs"]) == 11, "recovered pin count")
for path, expected in prior["recovered_main_blobs"].items():
    need(blob(BASE, path) == blob(head, path) == expected, "recovered identity")
    need(git("ls-tree", BASE, "--", path) == git("ls-tree", head, "--", path), "recovered tree")
print("RECOVERY_FILES_UNCHANGED 11/11")
frozen = prior["frozen_license"]
path = frozen["path"]
raw = git("show", f"{head}:{path}")
need(blob(head, path) == blob(BASE, path) == frozen["blob"] and
     len(raw) == frozen["bytes"] and sha(raw) == frozen["prior_evidence_expected_sha256"],
     "frozen source bytes")
print("CURRENT_FROZEN_LICENSE_UNCHANGED PASS")

runs = data["historical_ci"]
need(len(runs) == 5 and len({r["run_id"] for r in runs}) == 5, "historic receipt count")
for r in runs:
    actual = run_meta(r["run_id"])
    need(actual.get("head_sha") == r["head"] and actual.get("status") == r["status"]
         and actual.get("conclusion") == r["conclusion"] and not r["formal"], "historic receipt")
print("HISTORIC_CI_METADATA 5/5 (not formal)")

numbers = [1, 2, 3, 8, 9, 10]
rows = {x["number"]: x for x in data["rows"]}
need(list(rows) == data["scope"]["handled_rows"] == numbers, "delegated row set")
need(all(x["status"] == "HOLD" and x["missing"] for x in rows.values()), "held row matrix")

a = rows[1]
for item in a["observed_android_manifest"]:
    source = git("show", f"{item['head']}:android-app/pubspec.yaml")
    actual = [x.strip() for x in source.decode("utf-8").splitlines() if x.startswith("version:")]
    need(blob(item["head"], "android-app/pubspec.yaml") == item["blob"]
         and actual == [item["version"]], "Android source version identity")
    print("ANDROID_VERSION_IDENTITY PASS " + item["head"] + " " + item["version"])
need(len(a["observed_android_manifest"]) == 4, "Android observed count")
requested = next(x for x in a["observed_android_manifest"] if x["head"] == a["prior_head_with_requested_version"])
need(requested["version"].endswith("+30001") and a["requested_version_code"] == 30001
     and a["stage_a_current_same_head_acceptance_evidence"] is None
     and a["stage_a_separate_approved_frozen_head_original"] is None
     and a["stage_b_authorized"] is False, "stage boundary")
print("ROW1_ANDROID_SOURCE_IDENTITIES 4/4; STAGE_A HOLD; STAGE_B NOT_AUTHORIZED")

w = rows[2]
for item in w["identities"]:
    content = git("show", f"{item['head']}:{path}")
    need(blob(item["head"], path) == item["blob"] and sha(content) == item["sha256"]
         and len(content) == item["bytes"], "license candidate identity")
    print(f"LICENSE_IDENTITY PASS {item['role']} blob={item['blob']} bytes={item['bytes']} sha256={item['sha256']}")
matches = [item for item in w["identities"] if item["sha256"].startswith(w["reported_short_identifier"])]
need(len(w["identities"]) == 3 and len(matches) == 1
     and matches[0]["sha256"] == w["candidate_full_sha256"]
     and matches[0]["role"] == "WEB_CANDIDATE_NOT_ADOPTED"
     and w["web_scope_approval_original"] is None and not w["new_freeze_approved"], "new freeze hold")
print("ROW2_LICENSE_IDENTITIES 3/3; d4dbd22f SHA256 prefix resolved; NEW_FREEZE HOLD")

f20 = rows[3]
need(f20["approved_f20_decision_original"] is None and f20["independently_accepted_count"] is None
     and f20["existing_guards_preserved"] and not f20["legacy_route_allow_authorized"], "F20 fail closed")
print("ROW3_F20 HOLD; proposed 38 is not independent evidence; NO_RELAXATION")

attachments = data["source_attachments"]
need(all(hex_digest(attachments[k][x]) for k in ("first", "second") for x in ("archive_sha256", "report_sha256"))
     and attachments["second"]["manifest_identity"] == {"matched": 7, "total": 7},
     "attachment record format")
print("ATTACHMENT_RECORD_STRUCTURE PASS (source bytes read outside CI; not reopened here)")
fb = rows[8]
need(not any(fb[k] for k in ("new_real_feedback_submitted", "new_real_arrival_independently_verified",
                             "new_real_failure_paths_independently_verified")), "feedback evidence distinction")
print("ROW8_FEEDBACK HOLD; historic isolation is not real arrival")

de = rows[9]
g = de["numbered_g_decision_originals"]
need([x["id"] for x in g] == [f"G{i}" for i in range(1, 10)]
     and all(x["status"] == "HOLD_ORIGINAL_MISSING" and x["exact_text"] is None
             and x["approval_source"] is None for x in g), "G1-G9 original status")
need(de["history_scope_report"]["listed"] == 8 and de["history_scope_report"]["missing_or_pending"] == 4
     and de["history_scope_report"]["total"] == 12 and de["formal_scope_acceptance"] == {"passed": 0, "total": 12}
     and not de["production_armed"], "deletion scope")
print("ROW9_G1_G9 9/9 HOLD missing original; historic 8+4 scope not approvals; FORMAL_SCOPE 0/12")

win = rows[10]
for ref in (win["candidate_head"], win["earlier_evidence_head"]):
    need(git_text("cat-file", "-t", ref) == "commit", "Windows evidence commit")
need(win["independent_install_lifecycle"] == {"passed": 0, "total": 5}, "Windows lifecycle")
print("ROW10_WINDOWS HOLD; parent 9/9 not independent; lifecycle 0/5")
need(all(data["safety_summary"].values()), "safety boundaries")
print("GOVERNANCE_ROWS 6/6 HOLD")
print("MATRIX_CONSISTENCY PASS (evidence only)")
print("FORMAL_ACCEPTANCE 0/8")
print("STATIC_ONLY no remote/host/build/install/deletion/feedback/deploy/sign execution")

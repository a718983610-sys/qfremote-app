"""Read Git records only. Never execute any checked-out project module."""
import json
import re
import subprocess
from pathlib import Path

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
HIST = "96d36eecb85f893cc109010b104976bce8fb8dfb"
SCOPE = "ops/stranger-evidence-20261231"
PATHS = {
    f"{SCOPE}/provenance.json",
    f"{SCOPE}/check_provenance.py",
    ".github/workflows/stranger-evidence-provenance-20261231.yml",
}
FIELDS = {
    "owner_consent_identity", "package_and_user_disclosure",
    "same_subject_authorization", "revocation_outcome",
    "independent_host_execution", "human_verified_correspondence",
    "human_verified_payment",
}

def git(*args):
    return subprocess.check_output(["git", *args], text=True)

def rows(markdown):
    result = {}
    for line in markdown.splitlines():
        match = re.match(r"^\|\s*([A-Q][12])\s*\|", line)
        if match:
            code = match.group(1)
            assert code not in result, "duplicate row"
            result[code] = [col.strip() for col in line.strip("|").split("|")]
    return result

r = json.loads(Path(f"{SCOPE}/provenance.json").read_text(encoding="utf-8"))
hist = r["historical_source"]
assert r["base"] == BASE and hist["commit"] == HIST
assert git("rev-parse", BASE + "^{tree}").strip() == r["base_tree"]
assert git("merge-base", BASE, HIST).strip() == hist["merge_base"]
distance = git("rev-list", "--left-right", "--count", f"{BASE}...{HIST}").split()
assert list(map(int, distance)) == [hist["behind"], hist["ahead"]]
print("HEAD=" + git("rev-parse", "HEAD").strip())
print(f"HISTORICAL_DIVERGENCE ahead={hist['ahead']} behind={hist['behind']}")
assert set(git("diff", "--name-only", BASE, "HEAD").splitlines()) == PATHS
print("AUDIT_ONLY_PATHS 3/3")
docs = {}
for doc in hist["documents"]:
    obj = f"{HIST}:{doc['path']}"
    assert git("rev-parse", obj).strip() == doc["blob"]
    assert not git("ls-tree", BASE, "--", doc["path"]).strip()
    docs[doc["role"]] = git("cat-file", "blob", obj)
assert set(docs) == {"acceptance_plan", "journey_notes"}
print("HISTORICAL_DOCUMENT_BLOBS 2/2; BASE_SAME_PATHS 0/2")
plan = rows(docs["acceptance_plan"])
assert set(plan) == {a + n for a in "ABCDEFGHIJKLMNOPQ" for n in ["1", "2"]}
assert all(len(cols) == 5 for cols in plan.values())
not_captured = sum("未拍摄" in cols[3] for cols in plan.values())
not_pass = sum("未通过" in cols[4] for cols in plan.values())
assert not_captured == 34 and not_pass == 33 and "0/8" in plan["Q2"][4]
assert "3.0.1" in " ".join(plan["P1"])
assert "0/8" in docs["journey_notes"]
print("HISTORICAL_PLAN_ROWS 34; NOT_CAPTURED 34/34; MARKED_NOT_PASSED 33/34; Q2 0/8")
print("APPLE_ROW_P1 deferred, excluded from 3.0 scope")
entries = r["qualified_originals"]
assert set(entries) == FIELDS and all(x is None for x in entries.values())
assert r["evidence_status"] == "HOLD" and r["formal"] == "0/8"
print("CURRENT_INDEPENDENT_ORIGINALS_IN_RECORD 0/7; NO_EXTERNAL_TEST_PERFORMED")
print("STRANGER_END_TO_END HOLD; FORMAL 0/8")
raise SystemExit(2)

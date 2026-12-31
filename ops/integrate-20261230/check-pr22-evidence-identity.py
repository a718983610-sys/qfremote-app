"""Read-only Git object provenance for PR 22; no product code or live service is run.

Observations recorded from public PR and Actions metadata on 2026-12-31:
* PR #22 is open/draft; its target is 3.0, not main.
* 52881196130: android/bridge/browser simulation jobs success.
* 52881196156: Windows external evidence and matrix jobs fail, exit 1.
  Windows log: no matching independently pinned acceptance record.
  Apple failure is recorded separately and not a 3.0 platform requirement.
* The matrix reports GitHub's PR test-merge identity, not the source head.
These are observations of prior CI, not new external acceptance or deployment.
"""
import os
import subprocess
from urllib.request import Request, urlopen
import json

MAIN = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
BASE = "6d2b2f65be564bdca28beb2d76ca4ffbab1bc69d"
HEAD = "b7a1293b572952941ecb17786415091c6a7329dc"
TEST_MERGE = "39f31eda91cfc0c98386f45c6eeaad484b8ab7e9"
PATCHES = ["d972a471839a44fe225f5be115fdd8a52c6e3824",
           "593ab236554e26088f519471297c6b57d707df9c"]
ALLOWED = {".github/workflows/pr22-evidence-identity-20261231.yml",
           "ops/integrate-20261230/check-pr22-evidence-identity.py"}

def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()

def names(a, b):
    raw = subprocess.check_output(["git","diff","--no-renames","--name-only","-z",a,b])
    return {s.decode("utf-8") for s in raw.split(b"\0") if s}

def exists(ref, path):
    return subprocess.run(["git","cat-file","-e",ref+":"+path],
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode == 0

def api(path):
    req = Request("https://api.github.com/repos/a718983610-sys/qfremote-app/" + path,
                  headers={"Accept":"application/vnd.github+json","User-Agent":"qf-pr-metadata-audit",
                           "Authorization":"Bearer "+os.environ["GITHUB_TOKEN"]})
    with urlopen(req,timeout=20) as r:
        return json.load(r)

assert names(MAIN, "HEAD") == ALLOWED
assert git("diff","--name-only",MAIN,"HEAD","--","server","integrations") == ""
print("HEAD=" + git("rev-parse","HEAD"))
print("AUDIT_ONLY_PATHS 2/2; SERVER_INTEGRATIONS_UNCHANGED PASS")
# Receipt identity is immutable: compare the stored test merge's parents, not moving branch names.
parents = [x["sha"] for x in api("git/commits/"+TEST_MERGE)["parents"]]
assert parents == [BASE, HEAD], parents
print("PR_TEST_MERGE_PARENTS PASS base="+BASE+" source="+HEAD+" merged_test="+TEST_MERGE)
for run, expected in [(52881196130,"success"),(52881196156,"failure")]:
    data = api("actions/runs/"+str(run))
    assert data["head_sha"] == HEAD and data["conclusion"] == expected
    print(f"ORIGINAL_RUN id={run} source={HEAD} conclusion={expected}")
for job, name, conclusion in [(163710078118,"windows","failure"),
                               (163715166034,"candidate-matrix","failure"),
                               (163710077814,"apple / p0-build","failure")]:
    d = api("actions/jobs/"+str(job))
    assert d["run_id"] == 52881196156 and d["name"] == name and d["conclusion"] == conclusion
    failed = [s["name"] for s in d["steps"] if s["conclusion"] == "failure"]
    print(f"ORIGINAL_JOB id={job} name={name} failed_step={failed}")
for sha in PATCHES:
    assert git("merge-base",sha,HEAD) == sha
    changed = names(sha+"^",sha)
    after = git("rev-list",sha+".."+HEAD).splitlines()
    touched = set()
    for c in after:
        touched |= names(c+"^",c)
    present = sum(exists(MAIN,p) for p in changed)
    print(f"PATCH_OBJECTS {sha} paths={len(changed)} present_in_fixed_main={present} "
          f"absent_in_fixed_main={len(changed)-present} later_commits={len(after)} "
          f"paths_touched_again={len(changed & touched)} "
          f"net_paths_changed_again={len(changed & names(sha,HEAD))}")
print("EXTERNAL_WINDOWS_ACCEPTANCE HOLD; LIVE_BYTES_NOT_SUPPLIED; FORMAL_ACCEPTANCE 0/8")
print("METADATA_ONLY no build, application execution, test replay, conflict resolution or deploy")

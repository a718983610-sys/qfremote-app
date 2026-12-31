"""Read-only provenance and evidence qualification for a fixed candidate; no app/test execution."""
import hashlib
import json
import re
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

MAIN = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
CANDIDATE = "770f35b4ab3e17eb966821bc57ce8ba3e61f47ce"
WEB = "cfec8cf3bb07cb1b5fd7523b2203df738d37084c"
REPO = "a718983610-sys/qfremote-app"
RECORD = "ops/integrate-20261230/merge-770f-evidence-provenance-20261231.json"
CHECKER = "ops/integrate-20261230/check-merge-770f-evidence-provenance-20261231.py"
WORKFLOW = ".github/workflows/merge-770f-evidence-provenance-20261231.yml"

def git(*args):
    return subprocess.check_output(["git", *args])

def text(*args):
    return git(*args).decode("utf-8").strip()

def need(cond, label):
    if not cond:
        raise SystemExit("PROVENANCE_INCONSISTENT " + label)

def tree(ref, directories=False):
    opts = ["ls-tree", "-r", "-z"] + (["-t"] if directories else [])
    entries = {}
    for line in git(*opts, ref).split(b"\x00"):
        if not line:
            continue
        info, path = line.split(b"\t", 1)
        mode, kind, sha = info.decode("ascii").split(" ")
        entries[path.decode("utf-8")] = (kind, sha)
    return entries

def blob(ref, path):
    return text("rev-parse", f"{ref}:{path}")

def action_metadata(sha):
    href = f"https://api.github.com/repos/{REPO}/actions/runs?head_sha={sha}&per_page=100"
    req = Request(href, headers={"Accept": "application/vnd.github+json",
                                 "User-Agent": "qfremote-static-candidate-provenance"}, method="GET")
    try:
        with urlopen(req, timeout=20) as response:
            info = json.load(response)
    except HTTPError as exc:
        raise SystemExit(f"GITHUB_RUN_METADATA_HOLD HTTP {exc.code}") from None
    except URLError:
        raise SystemExit("GITHUB_RUN_METADATA_HOLD network unavailable") from None
    need(all(run.get("head_sha") == sha for run in info.get("workflow_runs", [])), "exact-head API filter")
    return info["total_count"]

head = text("rev-parse", "HEAD")
print("HEAD=" + head)
print("MAIN_BASE=" + MAIN)
print("QUALIFIED_CANDIDATE=" + CANDIDATE)
need(text("merge-base", MAIN, head) == MAIN, "audit branch base")
changed = set(git("diff", "--name-only", "-z", "--no-renames", MAIN, head)
              .decode("utf-8").split("\x00")) - {""}
need(changed == {RECORD, CHECKER, WORKFLOW}, "audit-only diff")
print("AUDIT_ONLY_PATHS 3/3")
record = json.loads(git("show", f"{head}:{RECORD}"))
need(record["kind"] == "STATIC_PROVENANCE_ONLY" and record["main"]["head"] == MAIN
     and record["candidate"]["head"] == CANDIDATE and record["candidate"]["disposition"] == "UNADOPTED_HOLD",
     "record scope")
need(text("rev-parse", MAIN + "^{tree}") == record["main"]["tree"]
     and text("rev-parse", CANDIDATE + "^{tree}") == record["candidate"]["tree"], "pinned source trees")
print("FIXED_TREES 2/2")
c = record["compare"]
left, right = map(int, text("rev-list", "--left-right", "--count", MAIN + "..." + CANDIDATE).split())
need((left, right) == (c["main_ahead"], c["candidate_ahead"])
     and text("merge-base", MAIN, CANDIDATE) == c["merge_base"], "diverged lineage")
print(f"CANDIDATE_VS_MAIN ahead={right} behind={left} merge_base={c['merge_base']}")
history = record["lineage"]
cursor = CANDIDATE
need(len(history) == 7, "web lineage count")
for row in history:
    need(row["head"] == cursor and text("rev-parse", cursor + "^") == row["parent"],
         "linear candidate ancestry")
    cursor = row["parent"]
need(cursor == WEB and record["prior_web"]["head"] == WEB, "web base")
need({int(n) for x in history for n in x["batch_marks"] if n.isdigit()} == {1, 2, 3, 4},
     "batch ordinal record")
print("CANDIDATE_ANCESTRY 7/7 commits above prior Web head; Web batch metadata 1-4")

m, k = tree(MAIN), tree(CANDIDATE)
counts = record["full_tree"]
need(len(tree(MAIN, True)) == counts["main_entries"] and len(tree(CANDIDATE, True)) == counts["candidate_entries"],
     "full tree entry counts")
need(len(m) == counts["main_nontree"] and len(k) == counts["candidate_nontree"], "non-directory totals")
matched = sum(m[p] == k[p] for p in m.keys() & k.keys())
different = sum(m[p] != k[p] for p in m.keys() & k.keys())
main_only, candidate_only = len(m.keys() - k.keys()), len(k.keys() - m.keys())
need((matched, different, main_only, candidate_only) ==
     (counts["matched_sha_type"], counts["different_sha_type"], counts["main_only"], counts["candidate_only"]),
     "path/object comparison")
print(f"FULL_TREE_IDENTITIES main={len(m)} candidate={len(k)} matched={matched} different={different} main_only={main_only} candidate_only={candidate_only}")
need(sum(p.startswith(("AppleApp/", "SwiftPackage/")) for p in k) == counts["apple_source_nontree"], "Apple source presence")
need(sum(p.startswith("website/official/") for p in k) == counts["website_official_nontree"], "website source presence")
need(sum(p.startswith("ops/integrate-20261230/") for p in k) == counts["older_ops_integrate_20261230_nontree"], "historical material presence")
print(f"SOURCE_ONLY Apple_related_entries={counts['apple_source_nontree']} official_web_entries={counts['website_official_nontree']} older_integration_evidence_entries={counts['older_ops_integrate_20261230_nontree']}")

recovery = record["recovered_identity"]
need(len(recovery["items"]) == 11, "main recovery count")
statuses = {"MATCH": 0, "DIFFERENT": 0, "MISSING": 0}
for item in recovery["items"]:
    path = item["path"]
    need(m[path][1] == item["base"] and blob(head, path) == item["base"], "audit branch recovered bytes")
    actual = k.get(path)
    status = "MISSING" if actual is None else "MATCH" if actual[1] == item["base"] else "DIFFERENT"
    need(status == item["status"] and (None if actual is None else actual[1]) == item["head"],
         "candidate recovery object identity")
    statuses[status] += 1
    print("CANDIDATE_RECOVERED_BLOB " + status + " " + path)
need((statuses["MATCH"], statuses["DIFFERENT"], statuses["MISSING"]) ==
     (recovery["matched"], recovery["different"], recovery["missing"]), "recovery identity summary")
print(f"RECOVERED_MAIN_AUDIT_BRANCH_UNCHANGED 11/11; CANDIDATE_MATCH {statuses['MATCH']}/11 DIFFERENT {statuses['DIFFERENT']}/11")

license_info = record["frozen_license"]
path = license_info["path"]
for ref, key in ((MAIN, "main"), (CANDIDATE, "candidate"), (head, "main")):
    expected = license_info[key]
    raw = git("show", f"{ref}:{path}")
    need(blob(ref, path) == expected["blob"] and len(raw) == expected["bytes"]
         and hashlib.sha256(raw).hexdigest() == expected["sha256"], "license identity")
print("CURRENT_FROZEN_LICENSE_UNCHANGED PASS")
print("CANDIDATE_LICENSE_SHA256 " + license_info["candidate"]["sha256"])
need(not license_info["same_as_main"] and not license_info["new_freeze_approved"]
     and license_info["main"]["blob"] != license_info["candidate"]["blob"], "new freeze hold")
print("NEW_FREEZE HOLD candidate bytes differ from current freeze")

qual = record["report_qualification"]
for item in qual["sampled_existing_records"]:
    s = git("show", f"{CANDIDATE}:{item['path']}").decode("utf-8")
    need(blob(CANDIDATE, item["path"]) == item["blob"]
         and (CANDIDATE in s) == item["exact_candidate_head_mentioned"]
         and len(re.findall(r"\b44\s*/\s*44\b", s)) == item["explicit_44of44_markers"]
         and bool(re.search(r"2026[-/]12[-/]31|20261231", s)) == item["date_20261231_mentioned"],
         "sample report identity/counts")
    if item["date"] is not None:
        need(json.loads(s).get("date") == item["date"], "historic report date")
print("SAMPLED_EXISTING_REPORT_IDENTITIES 3/3; no exact-head dual raw evidence in sampled records")
pattern = re.compile(r"20261231|guard44|44.*(result|report|receipt|raw)|(?:result|report|receipt|raw).*44|four.batch", re.I)
nonprogram = [p for p,(kind,_) in k.items() if kind=="blob" and pattern.search(p)
              and not p.endswith((".cjs", ".js", ".ps1", ".sh"))]
need(len(nonprogram) == qual["tree_filename_search"]["nonprogram_matches"], "report filename search")
print("QUALIFYING_NONPROGRAM_REPORT_FILENAMES " + str(len(nonprogram)))
p = qual["parent_reported"]
need(qual["status"] == "HOLD" and p["suite_A"] == p["suite_B"] == "44/44"
     and p["independent_fixed_head_raw_A"] is None and p["independent_fixed_head_raw_B"] is None
     and not p["independent_acceptance"], "parent report is not accepted")
print("DUAL_44_PARENT_REPORT_ONLY A=44/44 B=44/44; independent exact outputs HOLD")

observed = record["ci_metadata_capture"]["observed_heads"]
need(len(observed) == 7 and all(all(event["count"] == 0 for event in item["events"]) for item in observed)
     and record["ci_metadata_capture"]["exact_head_schedule_count"] == 0, "historic CI capture")
for item in observed:
    count = action_metadata(item["head"])
    need(count == 0, "new action metadata found; requalify its scope")
    print(f"FRESH_ALL_EVENT_GITHUB_RUN_COUNT {item['head']} {count}")
print("FRESH_ACTION_METADATA 7/7 exact heads queried (zero runs)")

safety = record["safety"]
need(safety["formal_acceptance"] == {"passed": 0, "total": 8}
     and all(not v for k,v in safety.items() if k!="formal_acceptance"), "safety boundaries")
print("PROVENANCE_RECORD_CONSISTENCY PASS (identity and gaps only)")
print("CANDIDATE_RELEASE HOLD")
print("FORMAL_ACCEPTANCE 0/8")
print("STATIC_ONLY no product execution, guard test execution, build, merge, deployment or signing")

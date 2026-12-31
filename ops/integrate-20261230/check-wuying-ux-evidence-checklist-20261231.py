"""Static coverage and record-boundary check for the UX benchmark; no product testing."""
import json
import re
import subprocess
from urllib.parse import urlparse

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
RECORD = "ops/integrate-20261230/wuying-ux-evidence-checklist-20261231.json"
DOC = "docs/WUYING-UX-BENCHMARK-20261231.md"
CHECK = "ops/integrate-20261230/check-wuying-ux-evidence-checklist-20261231.py"
WORKFLOW = ".github/workflows/wuying-ux-evidence-checklist-20261231.yml"

def git(*args):
    return subprocess.check_output(["git", *args])

def gt(*args):
    return git(*args).decode("utf-8").strip()

def need(cond, label):
    if not cond:
        raise SystemExit("CHECKLIST_INCOMPLETE " + label)

head = gt("rev-parse", "HEAD")
print("HEAD=" + head)
print("BASE=" + BASE)
need(gt("merge-base", BASE, head) == BASE, "documentation base")
changed = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head)
              .decode("utf-8").split("\x00")) - {""}
need(changed == {RECORD, DOC, CHECK, WORKFLOW}, "documentation-only changed paths")
print("NON_PRODUCT_PATHS 4/4")
path = "server/ext/license-core.js"
need(gt("rev-parse", f"{BASE}:{path}") == gt("rev-parse", f"{head}:{path}"),
     "frozen license unchanged")
print("FROZEN_LICENSE_UNCHANGED PASS")

data = json.loads(git("show", f"{head}:{RECORD}"))
doc = git("show", f"{head}:{DOC}").decode("utf-8")
need(data["kind"] == "NON_OPERATIONAL_UX_BENCHMARK" and data["base"] == BASE, "record kind")
scope = data["scope"]
need(scope["targets"] == ["Windows", "Android", "Web-desktop", "Web-mobile"]
     and scope["apple_deferred"] == "3.0.1" and scope["metrics_promises"] is None
     and scope["formal_acceptance"] == {"passed": 0, "total": 8}
     and scope["ux_coverage_only"] == 11 and scope["ux_accepted"] == 0
     and scope["governance_accepted"] == 0, "scope/result boundaries")
need(len(data["execution_limits"]) == 11 and not any(data["execution_limits"].values()),
     "no execution permission")
print("SCOPE_AND_NON_EXECUTION PASS")

sources = {s["id"]: s for s in data["sources"]}
need(len(sources) == len(data["sources"]) == 12, "source count")
for sid,s in sources.items():
    url = urlparse(s["url"])
    need(url.scheme == "https" and url.hostname == "help.aliyun.com"
         and s["source_type"] == "OFFICIAL_HELP" and s["accessed"] == data["observed_date"]
         and s["documented_summary"] and s["url"] in doc, "official source record " + sid)
print("OFFICIAL_SOURCE_RECORDS 12/12 (citation structure only; manually researched, not fetched by CI)")

dependencies = {d["id"]:d for d in data["governance_dependencies"]}
need(list(dependencies) == [f"H{i}" for i in range(1,8)], "seven governance ids")
need(all(d["status"] == "GOVERNANCE_HOLD" and d["dependency"] for d in dependencies.values()),
     "governance hold")
items = {i["id"]:i for i in data["items"]}
need(list(items) == [f"U{i:02d}" for i in range(1,12)], "eleven UX ids")
need(re.findall(r"^### (U\d\d) ",doc,re.M) == list(items), "readable eleven items")
seen = set()
for uid,item in items.items():
    need(item["product_status"] == "HOLD_UNVERIFIED" and item["formal_result"] is None, "not a product pass")
    need(item["sources"] and set(item["sources"]) <= sources.keys(), "source linkage")
    need(item["governance_dependencies"] and set(item["governance_dependencies"]) <= dependencies.keys(),
         "governance linkage")
    need(bool(item["platforms"]) and set(item["platforms"]) <= set(scope["targets"]), "platform applicability")
    for key in ("title","reference_status","proposed_target","scope_limit","required_evidence",
                "negative_or_failure","consent_boundary"):
        need(isinstance(item[key],str) and item[key].strip(), "complete user-facing row " + uid)
    seen.update(item["governance_dependencies"])
    print("UX_COVERAGE PASS " + uid + " (unverified product target)")
need(seen == dependencies.keys(), "all governance dependencies referenced")
need(all(f"| {key} |" in doc for key in dependencies), "readable governance linkage")
need(items["U06"]["reference_status"] == items["U07"]["reference_status"]
     == "METRIC_CONCEPT_ONLY_NO_COMPARABLE_VALUE", "no numeric comparative claim")
need(len(data["evidence_fields"]) == len(set(data["evidence_fields"])) == 9, "evidence fields")
print("UX_CHECKLIST_COVERAGE 11/11")
print("GOVERNANCE_MAPPING 7/7 HOLD")
print("METRIC_BENCHMARK_NUMERIC_PROMISE none")
print("UX_INDEPENDENT_ACCEPTANCE 0/11")
print("FORMAL_ACCEPTANCE 0/8")
print("CHECKLIST_STRUCTURE PASS; no product functionality, performance or comparative test executed")

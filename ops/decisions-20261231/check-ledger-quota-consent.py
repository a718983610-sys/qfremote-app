"""Validate the candidate paper record only. Never apply it to a product or a ledger."""
import copy
import json
from pathlib import Path
import subprocess

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
ROOT = "ops/decisions-20261231/"
RECORD = ROOT + "ledger-quota-consent.json"
PATHS = {RECORD, ROOT + "LEDGER-QUOTA-CONSENT.md", ROOT + "check-ledger-quota-consent.py",
         ".github/workflows/ledger-quota-consent-record-20261231.yml"}

def check(record):
    if record["base"] != BASE or record["formal"] != {"passed": 0, "total": 8}:
        raise ValueError("not the recorded base or formal outcome")
    ledger = record["ledger"]
    if ledger["counts"] != [24, 83, 257, 50, 31, 40, 36] or sum(ledger["counts"]) != ledger["item_total"] or ledger["item_total"] != 521:
        raise ValueError("counts changed, including a total-preserving redistribution")
    decisions = ledger["nine_draft_decisions"]
    expected = [{"ordinal": n, "original": None, "decision": "HOLD_MISSING_ORIGINAL", "applied": False}
                for n in range(1, 10)]
    if decisions != expected or ledger["board_changed"] or ledger["copy_applied"]:
        raise ValueError("missing originals cannot be signed or applied")
    if record["planQuota"]["tier_values"] is not None or record["planQuota"]["unit_mapping_verified"]:
        raise ValueError("no authoritative SKU values were attached")
    purpose = record["purpose_b"]
    if purpose["source_text"] is not None or purpose["approval"] != "HOLD_MISSING_PURPOSE_TEXT" or purpose["silent_own_device_exemption"]:
        raise ValueError("missing notice or unconsented purpose")
    if record["deployment"] != {"count": 0, "release": False, "product_or_authority_changes": False}:
        raise ValueError("record is non-operational")

data = json.loads(Path(RECORD).read_text(encoding="utf-8"))
check(data)
bad_edits = [
    (("ledger", "counts"), [25, 82, 257, 50, 31, 40, 36]),
    (("ledger", "nine_draft_decisions", 0, "decision"), "APPROVED"),
    (("ledger", "copy_applied"), True),
    (("ledger", "board_changed"), True),
    (("planQuota", "tier_values"), {"ordinary": 0}),
    (("purpose_b", "silent_own_device_exemption"), True),
    (("deployment", "count"), 1),
]
for path, value in bad_edits:
    edited = copy.deepcopy(data)
    target = edited
    for component in path[:-1]:
        target = target[component]
    target[path[-1]] = value
    try:
        check(edited)
    except ValueError:
        continue
    raise RuntimeError("accepted invalid candidate record")
print("RECORD_NEGATIVE_SELFTEST 7/7")
changed = set(subprocess.check_output(["git", "diff", "--name-only", BASE, "HEAD"]).decode().splitlines())
if changed != PATHS:
    raise RuntimeError("unexpected path change")
print("RECORD_ONLY_PATHS 4/4")
print("LEDGER_REPORT_VECTOR 24/83/257/50/31/40/36 SUM=521")
print("NINE_ORIGINALS 0/9 HOLD; NO_COPY_APPLY; NO_BOARD_CHANGE")
print("PLAN_QUOTA_TIER_VALUES HOLD; NO_FINANCIAL_OR_ENTITLEMENT_CHANGE")
print("PURPOSE_B_APPROVAL HOLD; OWN_DEVICE_EXEMPTION false")
print("PRODUCT_BEHAVIOR_NOT_TESTED; DEPLOYED 0; FORMAL 0/8")

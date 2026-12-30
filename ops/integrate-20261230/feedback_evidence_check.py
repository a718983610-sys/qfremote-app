"""Offline redacted feedback evidence consistency check.

This tool does not send mail, access Inbox, call a relay, or grant acceptance.
A consistent envelope still requires independent verification of the originals.
"""
import datetime as dt
import json
import re
import sys
import unittest

HEX40 = re.compile(r"[0-9a-f]{40}\Z")
HEX64 = re.compile(r"[0-9a-f]{64}\Z")
REF = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z")
STAGES = ("submission", "relay", "inbox")
STATES = {"submission": {"SUBMITTED"}, "relay": {"ACCEPTED", "REJECTED"},
          "inbox": {"DELIVERED", "NOT_DELIVERED"}}

def result(state, reason):
    return {"state": state, "reason": reason, "formal_acceptance": False}

def stamp(value):
    if not isinstance(value, str):
        raise ValueError()
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.utcoffset() != dt.timedelta(0):
        raise ValueError()
    return parsed

def check(data):
    if not isinstance(data, dict):
        return result("INVALID", "record must be an object")
    if set(data) - {"candidate_head", "reference", *STAGES}:
        return result("INVALID", "unexpected top-level field")
    head, reference = data.get("candidate_head"), data.get("reference")
    if not isinstance(head, str) or not HEX40.fullmatch(head):
        return result("INVALID", "fixed candidate head required")
    if not isinstance(reference, str) or not REF.fullmatch(reference):
        return result("INVALID", "reference must be canonical UUIDv4")
    previous = None
    seen = {}
    gap = False
    for stage in STAGES:
        entry = data.get(stage)
        if entry is None:
            gap = True
            continue
        if gap:
            return result("INVALID", "stage present after missing prerequisite")
        if not isinstance(entry, dict) or set(entry) != {"reference", "candidate_head", "state", "observed_at", "evidence_sha256"}:
            return result("INVALID", "redacted stage shape invalid")
        if entry["reference"] != reference or entry["candidate_head"] != head:
            return result("INVALID", "stage identity mismatch")
        if not isinstance(entry["state"], str) or entry["state"] not in STATES[stage]:
            return result("INVALID", "unexpected stage state")
        if not isinstance(entry["evidence_sha256"], str) or not HEX64.fullmatch(entry["evidence_sha256"]):
            return result("INVALID", "stage original hash required")
        try:
            observed = stamp(entry["observed_at"])
        except (ValueError, TypeError, OverflowError):
            return result("INVALID", "UTC observation time required")
        if previous is not None and observed < previous:
            return result("INVALID", "observation time regressed")
        previous = observed
        seen[stage] = entry["state"]
    if seen.get("relay") == "REJECTED":
        if "inbox" in seen:
            return result("INVALID", "inbox outcome conflicts with relay rejection")
        return result("FAILURE_RECORDED", "relay rejected; independent original required")
    if seen.get("inbox") == "NOT_DELIVERED":
        return result("FAILURE_RECORDED", "no arrival recorded; independent original required")
    if seen.get("inbox") == "DELIVERED":
        return result("CONSISTENT_NOT_ACCEPTED", "same reference, head and ordered declared receipts; independently verify originals")
    return result("INCOMPLETE", "actual Inbox receipt not present")

class CheckTests(unittest.TestCase):
    def fixture(self):
        h, r = "a"*40, "12345678-abcd-4abc-8abc-123456789abc"
        return {
            "candidate_head": h, "reference": r,
            **{stage: {"candidate_head": h, "reference": r, "state": state,
                       "observed_at": f"2026-12-31T00:00:0{i}Z", "evidence_sha256": str(i+1)*64}
               for i, (stage, state) in enumerate(zip(STAGES, ("SUBMITTED", "ACCEPTED", "DELIVERED")))}
        }

    def test_complete_still_not_accepted(self):
        x = check(self.fixture())
        self.assertEqual(x["state"], "CONSISTENT_NOT_ACCEPTED")
        self.assertIs(x["formal_acceptance"], False)

    def test_relay_acceptance_is_not_delivery(self):
        x = self.fixture(); del x["inbox"]
        self.assertEqual(check(x)["state"], "INCOMPLETE")

    def test_same_id_required(self):
        x = self.fixture(); x["inbox"]["reference"] = "other"
        self.assertEqual(check(x)["state"], "INVALID")

    def test_same_head_required(self):
        x = self.fixture(); x["inbox"]["candidate_head"] = "b"*40
        self.assertEqual(check(x)["state"], "INVALID")

    def test_no_inbox_without_relay(self):
        x = self.fixture(); del x["relay"]
        self.assertEqual(check(x)["state"], "INVALID")

    def test_rejected_relay_is_failure(self):
        x = self.fixture(); x["relay"]["state"] = "REJECTED"; del x["inbox"]
        self.assertEqual(check(x)["state"], "FAILURE_RECORDED")

    def test_rejected_relay_conflict(self):
        x = self.fixture(); x["relay"]["state"] = "REJECTED"
        self.assertEqual(check(x)["state"], "INVALID")

    def test_no_arrival_is_failure(self):
        x = self.fixture(); x["inbox"]["state"] = "NOT_DELIVERED"
        self.assertEqual(check(x)["state"], "FAILURE_RECORDED")

    def test_timestamp_regression(self):
        x = self.fixture(); x["inbox"]["observed_at"] = "2026-12-30T00:00:00Z"
        self.assertEqual(check(x)["state"], "INVALID")

    def test_missing_hash(self):
        x = self.fixture(); x["inbox"]["evidence_sha256"] = ""
        self.assertEqual(check(x)["state"], "INVALID")

    def test_contact_fields_not_allowed(self):
        x = self.fixture(); x["inbox"]["contact"] = "redacted"
        self.assertEqual(check(x)["state"], "INVALID")

    def test_missing_utc_offset(self):
        x = self.fixture(); x["inbox"]["observed_at"] = "2026-12-31T00:00:02"
        self.assertEqual(check(x)["state"], "INVALID")

if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    else:
        try:
            print(json.dumps(check(json.load(sys.stdin)), ensure_ascii=False))
        except (ValueError, TypeError):
            print(json.dumps(result("INVALID", "invalid JSON")))
            sys.exit(2)

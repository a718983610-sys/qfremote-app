"""Synthetic tests only: no real device, account or performance claims."""

import copy
import hashlib
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from video_v6_field import check, blank_template

REVISION = "a" * 40


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build_document(per_group=30):
    document = {
        "manifest": {"revision": REVISION, "deployment": "deploy-a", "samples": {}},
        "rows": [],
    }
    for group in ("ordinary", "pro", "pro_expired"):
        for index in range(per_group):
            ref = f"ev-{group}-{index}"
            sample = {
                "group": group,
                "account": f"acct-{group}",
                "device": f"device-{group}",
                "ticket": f"ticket-{group}",
                "session": f"session-{group}-{index}",
                "build": "b" * 64,
                "scope": "authorized-device",
                "revision": REVISION,
                "deployment": "deploy-a",
                "reviewer": "reviewer-a",
                "origin": "physical",
                "artifact_sha256": digest(f"{group}-{index}-artifact"),
                "entitlement": {"ordinary": "ordinary", "pro": "pro_current", "pro_expired": "expired"}[group],
                "real_device": True,
                "fast_authorized": group == "pro",
                "stream_authorized": group == "pro",
                "stage_proofs": {},
            }
            metrics = {}
            for metric in ("first_feedback", "first_frame", "first_input_echo", "reconnect", "continuous_60s"):
                proof_ref = f"pf-{group}-{index}-{metric}"
                if group == "pro":
                    ms = 60000 + index if metric == "continuous_60s" else 100 + index
                    state = "observed"
                elif group == "ordinary":
                    if metric == "continuous_60s":
                        ms, state = None, "rejected"
                    else:
                        ms, state = 100 + index, "observed"
                else:
                    if metric == "continuous_60s":
                        ms, state = None, "not_run"
                    else:
                        ms, state = None, "rejected"
                proof = None
                if state in ("observed", "rejected"):
                    proof = {
                        "ref": proof_ref,
                        "state": state,
                        "ms": ms,
                        "started_at_ms": 1000,
                        "ended_at_ms": 1000 if ms is None else 1000 + ms,
                        "clock_source": "host-monotonic",
                        "sha256": digest(f"{proof_ref}-{index}"),
                    }
                    sample["stage_proofs"][metric] = proof
                metrics[metric] = {"state": state, "ms": ms, "proof_ref": proof_ref if proof else None}
            row = {key: sample[key] for key in sample if key != "stage_proofs"}
            row["evidence_ref"] = ref
            row["metrics"] = metrics
            document["manifest"]["samples"][ref] = sample
            document["rows"].append(row)
    return document


class FieldIntake(unittest.TestCase):
    def test_blank_template_is_not_evidence(self):
        with self.assertRaises(ValueError):
            check(blank_template())

    def test_complete_physical_manifest_passes_but_never_releases(self):
        result = check(build_document())
        self.assertFalse(result["release_verified"])
        self.assertTrue(result["sufficient_samples"])
        self.assertEqual(result["reported_groups"], 3)
        self.assertEqual(result["metrics"]["pro"]["continuous_60s"]["observed"], 30)
        self.assertEqual(result["metrics"]["ordinary"]["continuous_60s"]["observed"], 0)
        self.assertIsNotNone(result["metrics"]["ordinary"]["first_frame"].get("p50_ms"))
        self.assertIsNotNone(result["metrics"]["ordinary"]["first_frame"].get("p95_ms"))

    def test_ordinary_fast_or_stream_authorization_is_rejected(self):
        for field in ("fast_authorized", "stream_authorized"):
            document = build_document(3)
            document["rows"][0][field] = True
            document["manifest"]["samples"][document["rows"][0]["evidence_ref"]][field] = True
            with self.assertRaises(ValueError):
                check(document)

    def test_expired_group_cannot_observe_current_stream_or_continuity(self):
        document = build_document(3)
        target = next(row for row in document["rows"] if row["group"] == "pro_expired")
        metrics = target["metrics"]["first_frame"]
        metrics["state"] = "observed"
        metrics["ms"] = 120
        sample = document["manifest"]["samples"][target["evidence_ref"]]
        sample["stage_proofs"]["first_frame"].update({"state": "observed", "ms": 120, "ended_at_ms": 1120})
        with self.assertRaises(ValueError):
            check(document)

    def test_continuous_claim_below_sixty_seconds_is_rejected(self):
        document = build_document(3)
        row = next(r for r in document["rows"] if r["group"] == "pro")
        row["metrics"]["continuous_60s"]["ms"] = 59999
        document["manifest"]["samples"][row["evidence_ref"]]["stage_proofs"]["continuous_60s"]["ms"] = 59999
        with self.assertRaises(ValueError):
            check(document)

    def test_proof_window_must_match_the_reported_timing(self):
        document = build_document(3)
        row = next(r for r in document["rows"] if r["group"] == "pro")
        document["manifest"]["samples"][row["evidence_ref"]]["stage_proofs"]["first_frame"]["ended_at_ms"] += 1
        with self.assertRaises(ValueError):
            check(document)

    def test_cross_group_identity_reuse_is_rejected(self):
        document = build_document(3)
        expired = next(r for r in document["rows"] if r["group"] == "pro_expired")
        expired["account"] = "acct-pro"
        document["manifest"]["samples"][expired["evidence_ref"]]["account"] = "acct-pro"
        with self.assertRaises(ValueError):
            check(document)

    def test_fixture_or_loopback_origin_is_not_physical_evidence(self):
        for change in ("fixture", "loopback", None):
            document = build_document(3)
            document["rows"][0]["origin"] = change
            document["manifest"]["samples"][document["rows"][0]["evidence_ref"]]["origin"] = change
            with self.assertRaises(ValueError):
                check(document)
        document = build_document(3)
        document["rows"][0]["real_device"] = False
        document["manifest"]["samples"][document["rows"][0]["evidence_ref"]]["real_device"] = False
        with self.assertRaises(ValueError):
            check(document)

    def test_measured_metric_needs_a_bound_proof(self):
        document = build_document(3)
        row = next(r for r in document["rows"] if r["group"] == "ordinary")
        row["metrics"]["first_frame"]["proof_ref"] = None
        with self.assertRaises(ValueError):
            check(document)

    def test_reused_proof_digest_is_rejected(self):
        document = build_document(3)
        rows = [r for r in document["rows"] if r["group"] == "pro"]
        sample_a = document["manifest"]["samples"][rows[0]["evidence_ref"]]
        sample_b = document["manifest"]["samples"][rows[1]["evidence_ref"]]
        sample_b["stage_proofs"]["first_frame"]["sha256"] = sample_a["stage_proofs"]["first_frame"]["sha256"]
        with self.assertRaises(ValueError):
            check(document)

    def test_small_sample_is_valid_but_not_sufficient(self):
        result = check(build_document(3))
        self.assertFalse(result["sufficient_samples"])
        self.assertIsNone(result["metrics"]["pro"]["first_frame"].get("p95_ms"))


if __name__ == "__main__":
    unittest.main()

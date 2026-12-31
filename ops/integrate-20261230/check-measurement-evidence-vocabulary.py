"""Static review vocabulary tests. No product I/O, measurement, or formal acceptance."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent
DOC = json.loads((ROOT / "measurement-evidence-vocabulary-20261231.json").read_text(encoding="utf-8"))

def semantic_match(claim, recorded_kind):
    """Match the declared meaning only. Never confer verification."""
    return claim in DOC["categories"] and claim == recorded_kind

def comparable_metadata(a, b):
    """Compare labels only; not a measurement or performance comparison."""
    return all(a.get(k) is not None and a.get(k) == b.get(k)
               for k in ("source_label", "meaning_label", "scope_label"))

def single_window_scope(numerator_label, denominator_label, continuous):
    return numerator_label is not None and numerator_label == denominator_label and continuous is True

def report_kind(fixture):
    # Every fixture is synthetic. An exact semantic match remains synthetic.
    if fixture.get("synthetic") is True:
        return "SYNTHETIC_ONLY"
    return "INDEPENDENT_REVIEW_REQUIRED"

class VocabularyTests(unittest.TestCase):
    def test_response_is_not_execution(self):
        self.assertFalse(semantic_match("execution_reviewed", "response_record"))

    def test_response_is_not_presentation(self):
        self.assertFalse(semantic_match("presentation_reviewed", "response_record"))

    def test_first_data_is_not_completed_image(self):
        self.assertFalse(semantic_match("image_complete_reviewed", "first_data_record"))

    def test_completed_image_is_not_presentation(self):
        self.assertFalse(semantic_match("presentation_reviewed", "image_complete_reviewed"))

    def test_presentation_is_not_execution_receipt(self):
        self.assertFalse(semantic_match("execution_reviewed", "presentation_reviewed"))

    def test_exact_label_has_no_verification_effect(self):
        label = "presentation_reviewed"
        self.assertTrue(semantic_match(label, label))
        self.assertEqual(report_kind({"synthetic": True, "recorded_kind": label}), "SYNTHETIC_ONLY")

    def test_missing_label_does_not_match(self):
        self.assertFalse(semantic_match(None, None))

    def test_metadata_mismatch(self):
        a = {"source_label": "fixture-A", "meaning_label": "kind", "scope_label": "window-A"}
        self.assertFalse(comparable_metadata(a, dict(a, source_label="fixture-B")))
        self.assertFalse(comparable_metadata(a, dict(a, meaning_label="other-kind")))
        self.assertFalse(comparable_metadata(a, dict(a, scope_label="window-B")))

    def test_missing_metadata_not_comparable(self):
        self.assertFalse(comparable_metadata({}, {}))

    def test_distinct_window_labels_not_one_sample(self):
        self.assertFalse(single_window_scope("window-A", "window-B", True))

    def test_discontinuous_windows_not_one_sample(self):
        self.assertFalse(single_window_scope("window-A", "window-A", False))

    def test_single_window_identity_only(self):
        self.assertTrue(single_window_scope("window-A", "window-A", True))
        self.assertEqual(report_kind({"synthetic": True}), "SYNTHETIC_ONLY")

    def test_current_record_remains_hold(self):
        rows = DOC["current_review"]
        self.assertEqual({x["platform"] for x in rows}, {"Windows", "Android", "Web"})
        self.assertTrue(all(x["fixed_observation_receipt_sha256"] is None and x["current_evidence"] == "HOLD" for x in rows))
        self.assertEqual(DOC["formal_acceptance"], "0/8")

if __name__ == "__main__":
    unittest.main(verbosity=2)

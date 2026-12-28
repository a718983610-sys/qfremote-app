"""Offline build-metadata contract; uses only synthetic documents."""
import importlib.util
import json
from pathlib import Path
import unittest

file=Path(__file__).with_name('verify-readonly-pair.py')
spec=importlib.util.spec_from_file_location('readonly_pair',file)
pair=importlib.util.module_from_spec(spec)
spec.loader.exec_module(pair)


class CohortMetadata(unittest.TestCase):
    def test_ordinary_manifest_requires_the_integer_build_from_the_export(self):
        revision='a'*40
        expected={'revision':revision,'version':'3.0.0','build':30000,'role':'readonly-lab-static'}
        self.assertEqual(pair.read_web_metadata(json.dumps(expected).encode(),revision),expected)
        for wrong in (30000.0,'30000',True,None):
            with self.subTest(build=wrong), self.assertRaisesRegex(ValueError,'revision/version/role mismatch'):
                pair.read_web_metadata(json.dumps({**expected,'build':wrong}).encode(),revision)

    def test_metadata_reports_ambiguous_and_malformed_exports(self):
        raw=b'{"build":30000,"build":29999}'
        with self.assertRaisesRegex(ValueError,'duplicate cohort metadata field'):
            pair.read_web_metadata(raw,'a'*40)
        for raw in (b'{broken', b'['*10000+b'0'+b']'*10000):
            with self.subTest(size=len(raw)), self.assertRaisesRegex(ValueError,'invalid cohort metadata JSON|oversized cohort metadata'):
                pair.read_web_metadata(raw,'a'*40)

    def test_export_metadata_is_utf8(self):
        revision='a'*40
        expected={'revision':revision,'version':'3.0.0','build':30000,'role':'readonly-lab-static'}
        for codec in ('utf-16','utf-32'):
            with self.subTest(codec=codec), self.assertRaisesRegex(ValueError,'invalid cohort metadata JSON'):
                pair.read_web_metadata(json.dumps(expected).encode(codec),revision)

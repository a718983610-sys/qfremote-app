"""Require the actual Windows operator checklist to cover the release receipts."""
from pathlib import Path
import re
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'release'))
from windows_receipt_gate import CASES


class OperatorChecklist(unittest.TestCase):
    def test_one_manual_check_for_each_release_receipt(self):
        checklist = (HERE / 'CHECKLIST.md').read_text(encoding='utf-8')
        keys = re.findall(r'^- \[ \] \*\*人工 M\d\d：.*?\**.*?`([a-z_]+)`', checklist, re.M)
        self.assertCountEqual(keys, CASES)
        self.assertIn('五项均为人工项', checklist)

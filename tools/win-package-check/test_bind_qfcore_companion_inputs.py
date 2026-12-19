from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from bind_qfcore_companion_inputs import MEMBERS, load_expected, verify_extracted

REV = '1' * 40

class BuildContinuity(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.receipt = self.root / 'receipt.json'
        self.source = {}
        rows=[]
        for i, path in enumerate(MEMBERS, 1):
            payload=f'packaging test input {i}'.encode()
            self.source[MEMBERS[path]]=payload
            rows.append({'path':path,'bytes':len(payload),'sha256':sha256(payload).hexdigest(),
                         'markers':[], 'status':'NO_KNOWN_MARKERS','architecture':'AMD64/PE32+'})
        self.rows=rows
        self.save()

    def save(self, status='PREBUILD_OK', revision=REV):
        self.receipt.write_text(json.dumps({'status':status,'revision':revision,'companions':self.rows}))

    def test_all_three_exact(self):
        expected=load_expected(self.receipt,REV)
        for member, content in self.source.items():
            dest=self.root/'unpacked.bin'; dest.write_bytes(content)
            self.assertEqual(verify_extracted(expected,member,dest)['sha256'],sha256(content).hexdigest())

    def test_same_size_wrong_component(self):
        expected=load_expected(self.receipt,REV)
        names=list(self.source); dest=self.root/'unpacked.bin'
        dest.write_bytes(self.source[names[1]])
        with self.assertRaisesRegex(ValueError,'SHA-256 differs'):verify_extracted(expected,names[0],dest)

    def test_missing_record(self):
        self.rows.pop(); self.save()
        with self.assertRaisesRegex(ValueError,'three companion'):load_expected(self.receipt,REV)

    def test_duplicate_record(self):
        self.rows[1]=self.rows[0]; self.save()
        with self.assertRaisesRegex(ValueError,'duplicate'):load_expected(self.receipt,REV)

    def test_wrong_checkout_or_blocked(self):
        for options in ({'revision':'2'*40}, {'status':'BLOCKED_PREBUILD'}):
            self.save(**options)
            with self.assertRaisesRegex(ValueError,'blocked'):load_expected(self.receipt,REV)

if __name__=='__main__':unittest.main(verbosity=2)

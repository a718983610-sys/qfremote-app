"""Offline comparison never substitutes working copy bytes or implies recovery."""
import hashlib
import json
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest

import compare_drift_offline as drift


class OfflineDrift(unittest.TestCase):
    def test_checkout_changes_do_not_change_comparison_and_symlinks_are_not_blobs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def git(*args):
                return subprocess.check_output(["git","-C",folder,*args], text=True).strip()
            git("init","-q")
            (root/"web").mkdir()
            file = root/"web"/"page.html"
            file.write_bytes(b"first")
            (root/"web"/"linked").symlink_to("page.html")
            git("add",".")
            def commit():
                git("-c","user.name=QA","-c","user.email=qa@local.invalid","commit","-qm","fixture")
                return git("rev-parse","HEAD")
            first = commit()
            file.write_bytes(b"second")
            git("add","web/page.html")
            second = commit()
            git("update-index", "--chmod=+x", "web/page.html")
            third = commit()
            file.write_bytes(b"unsaved")
            rows = drift.compare(root, [first,second,third], [
                {"path":"web/page.html","sha256":hashlib.sha256(b"first").hexdigest()},
                {"path":"web/linked"}, {"path":"web/missing"},
            ])
            self.assertEqual([item["history_match"] for item in rows[0]["comparisons"]], ["match","different","different"])
            result = rows[0]["comparisons"]
            self.assertEqual([item["git_mode"] for item in result], ["100644","100644","100755"])
            self.assertEqual(result[1]["sha256"],result[2]["sha256"])
            self.assertEqual(rows[1]["comparisons"][0]["git_mode"],"120000")
            self.assertIsNone(rows[2]["comparisons"][0]["git_mode"])
            self.assertEqual([row["comparisons"][0]["state"] for row in rows], ["regular_blob","non_regular","missing"])
            self.assertTrue(all(row["action"] == "hold_no_current_provenance" for row in rows))
            self.assertEqual(file.read_bytes(), b"unsaved")

    def test_required_count_never_treats_a_partial_inventory_as_the_full_set(self):
        root = Path(__file__).resolve().parents[1]
        revision = subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)/'inventory.json'
            rows = [{'path':f'web/page-{i}.html'} for i in range(36)]
            command = [sys.executable, drift.__file__, str(source), '--revision', revision, '--expected-rows', '36']
            source.write_text(json.dumps(rows[:-1]))
            partial = subprocess.run(command,cwd=root,capture_output=True,text=True)
            self.assertEqual(partial.returncode,1)
            self.assertIn('expected 36 inventory rows, got 35',partial.stderr)
            self.assertEqual(partial.stdout,'')
            source.write_text(json.dumps(rows))
            complete = subprocess.run(command,cwd=root,capture_output=True,text=True)
            self.assertEqual(complete.returncode,0,complete.stderr)
            report = json.loads(complete.stdout)
            self.assertEqual(len(report),36)
            self.assertTrue(all(row['action']=='hold_no_current_provenance' for row in report))

    def test_friends_page_is_explicitly_protected_even_in_a_valid_inventory(self):
        root=Path(__file__).resolve().parents[1]
        head=drift.git(root,'rev-parse','HEAD').decode().strip()
        paths=['server/friends/friends.html','website/official/index.html']
        rows=drift.compare(root,[head],[{'path':p} for p in paths])
        self.assertEqual([r['action'] for r in rows],
                         ['hold_protected_live_path','hold_no_current_provenance'])
        self.assertEqual(rows[0]['comparisons'][0]['state'],'regular_blob')

    def test_explicit_inventory_digest_binds_report_to_the_received_file(self):
        root = Path(__file__).resolve().parents[1]
        rev = drift.git(root,'rev-parse','HEAD').decode().strip()
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)/'inventory.json'
            raw = b'[{"path":"web/example.html"}]'
            source.write_bytes(raw)
            digest = hashlib.sha256(raw).hexdigest()
            command = [sys.executable, drift.__file__, str(source), '--revision', rev,
                       '--expected-rows', '1', '--inventory-sha256', digest]
            good = subprocess.run(command, cwd=root, capture_output=True, text=True)
            self.assertEqual(good.returncode, 0, good.stderr)
            report = json.loads(good.stdout)
            self.assertEqual(report['inventory_sha256'], digest)
            self.assertEqual(report['classification'], 'offline-comparison-only')
            self.assertEqual(report['rows'][0]['action'], 'hold_no_current_provenance')
            source.write_bytes(raw + b' ')
            wrong = subprocess.run(command, cwd=root, capture_output=True, text=True)
            self.assertEqual(wrong.returncode, 1)
            self.assertIn('inventory SHA-256 differs', wrong.stderr)
            self.assertEqual(wrong.stdout, '')

    def test_raw_json_rejects_repeated_keys_before_reading_paths(self):
        root = Path(__file__).resolve().parents[1]
        revision = subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
        for row in ['{"path":"web/one","path":"web/two"}',
                    '{"path":"web/one","sha256":null,"sha256":"'+('a'*64)+'"}']:
            with self.subTest(row=row), tempfile.TemporaryDirectory() as tmp:
                source=Path(tmp)/'inventory.json'
                source.write_text('['+row+']')
                result=subprocess.run([sys.executable,drift.__file__,str(source),'--revision',revision],
                                      cwd=root,capture_output=True,text=True)
                self.assertEqual(result.returncode,1)
                self.assertIn('duplicate inventory JSON field',result.stderr)
                self.assertEqual(result.stdout,'')

    def test_ambiguous_or_duplicate_inputs_never_expand_to_other_files(self):
        for sample in ([{"path":"web/../page"}], [{"path":"web//page"}],
                       [{"path":"web/*"}], [{"path":"web/page"},{"path":"web/page"}],
                       [{"path":"web/page","sha256":"?"}], [{"path":"web/page","unknown":"x"}]):
            with self.subTest(sample=sample), self.assertRaises(ValueError):
                drift.inventory(sample)

    def test_malformed_nested_inventory_stops_without_emitting_a_partial_report(self):
        root=Path(__file__).resolve().parents[1]
        revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/'inventory.json'
            source.write_text('['*10000+'0'+']'*10000)
            result=subprocess.run([sys.executable,drift.__file__,str(source),'--revision',revision],
                                  cwd=root,capture_output=True,text=True,timeout=8)
        self.assertEqual(result.returncode,1)
        self.assertEqual(result.stdout,'')
        self.assertIn('offline inventory comparison stopped: inventory JSON nested too deeply',result.stderr)
        self.assertNotIn('Traceback',result.stderr)

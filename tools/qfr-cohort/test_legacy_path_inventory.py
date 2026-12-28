"""Exercise the offline, committed-tree-only inventory."""
from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('inventory-legacy-paths.py')

class LegacyInventory(unittest.TestCase):
    def test_exact_commit_separates_folder_counts_and_ignores_dirty_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            def git(*args):
                return subprocess.check_output(['git','-C',tmp,*args], text=True).strip()
            git('init','-q')
            for name, content in {
                'docs/old:note.md':'mesHCentral\nmeshcentral again\n',
                'server/current.js':'// meshcentral\n',
                'README.md':'nothing\n',
                'server/image.bin':b'\0meshcentral\x00',
            }.items():
                p=root/name
                p.parent.mkdir(exist_ok=True)
                p.write_bytes(content.encode() if isinstance(content,str) else content)
            git('add','.')
            git('-c','user.name=QA','-c','user.email=qa@local.invalid','commit','-qm','fixture')
            sha=git('rev-parse','HEAD')
            (root/'README.md').write_text('meshcentral\n')
            run=subprocess.run([sys.executable,SCRIPT,sha],cwd=root,capture_output=True,text=True)
            self.assertEqual(run.returncode,0,run.stderr)
            doc=json.loads(run.stdout)
            self.assertEqual(doc['revision'],sha)
            self.assertEqual(doc['matched_lines'],3)
            self.assertEqual(doc['matched_files'],2)
            self.assertEqual(doc['by_top_level'],{
                'docs':{'lines':2,'files':1}, 'server':{'lines':1,'files':1},
            })
            scoped=subprocess.run([sys.executable,SCRIPT,sha,'--scope','server'],
                                  cwd=root,capture_output=True,text=True)
            self.assertEqual(scoped.returncode,0,scoped.stderr)
            scoped_doc=json.loads(scoped.stdout)
            self.assertEqual(scoped_doc['scope'],'server')
            self.assertEqual((scoped_doc['matched_lines'],scoped_doc['matched_files']),(1,1))
            for scope in ('server/*', 'missing', 'docs/../server'):
                refused=subprocess.run([sys.executable,SCRIPT,sha,'--scope',scope],
                                       cwd=root,capture_output=True,text=True)
                self.assertEqual(refused.returncode,1)
                self.assertEqual(refused.stdout,'')
            self.assertFalse(doc['runtime_verified'])
            self.assertNotIn('meshcentral again',run.stdout)

    def test_tree_ref_is_not_a_commit(self):
        root=SCRIPT.parents[2]
        sha=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=root,text=True).strip()
        run=subprocess.run([sys.executable,SCRIPT,sha],cwd=root,capture_output=True,text=True)
        self.assertEqual(run.returncode,1)
        self.assertIn('local commit ID required',run.stderr)
        self.assertEqual(run.stdout,'')

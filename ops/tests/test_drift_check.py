import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]

class DriftTests(unittest.TestCase):
    def execute(self, mode):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            (root/'ops').mkdir()
            shutil.copy(ROOT/'ops/drift-check.sh', root/'ops/drift-check.sh')
            (root/'bin').mkdir()
            git=root/'bin/git'
            git.write_text('''#!/bin/bash
case "$1" in
fetch) exit 0;;
rev-parse) printf '%040d\\n' 1;;
rev-list) echo 0;;
ls-tree)
 case "$FIXTURE_MODE" in
 fail) exit 1;;
 empty) exit 0;;
 partial) echo server/webapp/app.js; exit 1;;
 *) echo server/webapp/app.js;;
 esac;;
show) printf 'fixture';;
esac
''')
            git.chmod(0o755)
            ssh=root/'workspace/qfremote/tokyo-ssh.sh'
            ssh.parent.mkdir(parents=True)
            ssh.write_text('''#!/bin/bash
if [ "$FIXTURE_MODE" = ssh-fail ]; then exit 255; fi
if [ "$FIXTURE_MODE" = drift ]; then printf '%064d  /opt/qfremote-webapp/app.js\\n' 0; else
printf 'fixture' | sha256sum | sed 's@  -@  /opt/qfremote-webapp/app.js@'
fi
''')
            ssh.chmod(0o755)
            env={**os.environ,'HOME':str(root),'PATH':str(root/'bin')+os.pathsep+os.environ['PATH'],'FIXTURE_MODE':mode}
            return subprocess.run(['bash',str(root/'ops/drift-check.sh')],env=env,capture_output=True,text=True)
    def test_execution_errors_never_report_success(self):
        for mode in ['fail','empty','partial','ssh-fail']:
            with self.subTest(mode=mode):
                result=self.execute(mode)
                self.assertEqual(result.returncode,1,result.stdout+result.stderr)
                self.assertNotIn('OK 全部',result.stdout)
    def test_three_way_exit_status(self):
        self.assertEqual(self.execute('ok').returncode,0)
        self.assertEqual(self.execute('drift').returncode,2)

if __name__=='__main__': unittest.main()

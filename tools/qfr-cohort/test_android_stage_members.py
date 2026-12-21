"""Offline staging must archive only exact reviewed files at a commit."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("stage-android-product.sh")
PROFILE = "tools/qfr-cohort/android-product/"


class AndroidStageMembers(unittest.TestCase):
    def test_stage_excludes_unlisted_member_and_rejects_unreviewed_path_types(self):
        with tempfile.TemporaryDirectory() as parent:
            root = Path(parent) / "source"
            root.mkdir()
            def git(*args):
                return subprocess.check_output(["git", "-C", root, *args], text=True)
            git("init","-q")
            for name, text in {
                PROFILE+"pubspec.yaml":"version: 3.0.0+30000\n",
                PROFILE+"pubspec.lock":"# fixture\n",
                "version.json":'{"version":"3.0.0","build":30000}',
                "android-app/android/gradle.properties":"# reviewed\n",
                "android-app/android/unlisted.jar":"fixture, not an executable\n",
            }.items():
                file=root/name
                file.parent.mkdir(exist_ok=True,parents=True)
                file.write_text(text)
            (root/"android-app/android/link.properties").symlink_to("gradle.properties")
            script = root/"stage.sh"
            shutil.copyfile(SCRIPT,script)
            for n,(member,accepted) in enumerate((
                ("android/gradle.properties",True),
                ("android",False),
                ("android/*.properties",False),
                ("android/link.properties",False),
                ("android/missing.properties",False),
                ("android/gradle.properties\nandroid/gradle.properties",False),
            )):
                with self.subTest(member=member):
                    (root/(PROFILE+"files.txt")).write_text(member+"\n")
                    git("add",".")
                    git("-c","user.name=QA","-c","user.email=qa@local.invalid","commit","-qm","fixture")
                    stage=Path(parent)/f"stage-{n}"
                    result=subprocess.run(["bash",script,stage],cwd=root,capture_output=True,text=True)
                    self.assertEqual(result.returncode==0,accepted,result.stderr)
                    if accepted:
                        self.assertTrue((stage/"android/gradle.properties").is_file())
                        self.assertFalse((stage/"android/unlisted.jar").exists())
                    else:
                        self.assertFalse(stage.exists())

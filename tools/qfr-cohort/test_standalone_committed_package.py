"""Exercise exact standalone package provenance using disposable local repos."""
from pathlib import Path
from hashlib import sha256
import os
import shutil
import subprocess
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "server/product-session/pack-standalone.sh"
MEMBERS = "tools/qfr-cohort/server-runtime-files.txt"
TARGET = "server/product-session/gateway.cjs"
ARCHIVE = "QFRemote-Server-3.0.0-independent.zip"


class StandaloneCommitted(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.repo = self.home / "checkout"
        self.repo.mkdir()
        self.git("init", "-q")
        for name in [SCRIPT, MEMBERS, "tools/qfr-cohort/check-standalone-service-member.py",
                     *(ROOT / MEMBERS).read_text().splitlines()]:
            target = self.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.repo, *args], text=True).strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=QA", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def build(self, revision, label="candidate"):
        out = self.home / label
        outcome = subprocess.run(
            ["bash", SCRIPT, str(out), "--expected-revision", revision],
            cwd=self.repo, text=True, capture_output=True,
            env={**os.environ, "QFEXT_NO_LISTEN":"1"}, timeout=35,
        )
        return out, outcome

    def test_wrong_revision_refused_before_output(self):
        out, run = self.build("1"*40)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("checkout HEAD", run.stderr)
        self.assertFalse(out.exists())

    def test_committed_members_go_in_even_if_git_archive_attributes_exclude_them(self):
        (self.repo / ".gitattributes").write_text(TARGET + " export-ignore\n")
        rev = self.commit()
        original = subprocess.check_output(["git", "-C", self.repo, "show", f"{rev}:{TARGET}"])
        (self.repo / TARGET).write_bytes(b"// unrelated working copy\n")
        out, run = self.build(rev)
        self.assertEqual(run.returncode, 0, run.stderr + run.stdout[-1400:])
        with ZipFile(out / ARCHIVE) as archive:
            self.assertEqual(archive.read(TARGET), original)
            self.assertEqual(archive.read("COMMIT.txt").decode().strip(), rev)

    def test_publish_pair_does_not_replace_an_existing_half(self):
        rev = self.git("rev-parse", "HEAD")
        for prior_name in (ARCHIVE, "ARCHIVE.sha256"):
            with self.subTest(prior=prior_name):
                label = "existing-" + prior_name
                out = self.home / label
                out.mkdir()
                prior = b"previous retained handoff"
                (out / prior_name).write_bytes(prior)
                _, run = self.build(rev, label=label)
                self.assertNotEqual(run.returncode, 0)
                self.assertEqual({f.name for f in out.iterdir()}, {prior_name})
                self.assertEqual((out / prior_name).read_bytes(), prior)

    def test_publish_pair_matches_and_preserves_unrelated_files(self):
        out = self.home / "candidate"
        out.mkdir()
        (out / "web-build.log").write_text("keep earlier build evidence")
        _, run = self.build(self.git("rev-parse", "HEAD"))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual({f.name for f in out.iterdir()}, {ARCHIVE, "ARCHIVE.sha256", "web-build.log"})
        digest = sha256((out / ARCHIVE).read_bytes()).hexdigest()
        self.assertEqual((out / "ARCHIVE.sha256").read_text(), f"{digest}  {ARCHIVE}\n")
        self.assertEqual((out / "web-build.log").read_text(), "keep earlier build evidence")

    def test_duplicate_members_are_rejected_without_an_output_directory(self):
        with (self.repo / MEMBERS).open("a") as dest:
            dest.write(TARGET + "\n")
        out, run = self.build(self.commit())
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("duplicate", run.stderr.lower())
        self.assertFalse(out.exists())

    def test_link_is_not_a_committed_regular_runtime_file(self):
        target = self.repo / TARGET
        target.unlink()
        target.symlink_to("standalone.cjs")
        out, run = self.build(self.commit())
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("regular", run.stderr.lower())
        self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)

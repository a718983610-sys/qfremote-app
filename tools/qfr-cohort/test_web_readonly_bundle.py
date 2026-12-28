"""Verify revision and build-time invariants for the offline static candidate."""
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
TOOL = Path("tools/qfr-cohort/build-readonly-web-zip.py")
LIST = TOOL.with_name("web-runtime-files.txt")
POLICY = TOOL.with_name("check-public-contact-policy.py")
WEB = Path("server/webapp")


class ReadOnlyBundle(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        files = (ROOT / LIST).read_text().splitlines()
        assets = json.loads((ROOT / WEB / "ASSETS.json").read_text())["files"]
        paths = [TOOL, LIST, POLICY, TOOL.with_name("check-web-legacy-payload.py"), Path("version.json")]
        paths.extend(WEB/(assets[f[1:]] if f.startswith("@") else f) for f in files)
        for rel in paths:
            target = self.root / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, target)
        self.git("init", "-q")
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def commit(self):
        self.git("add", "--all")
        self.git("-c", "user.name=QA", "-c", "user.email=qa@local.invalid", "commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def run_builder(self, name, *options, optimized=False):
        cmd = [sys.executable] + (["-O"] if optimized else [])
        path = self.root / name
        result = subprocess.run([*cmd, str(self.root/TOOL), str(path), *options],
                                cwd=self.root, capture_output=True, text=True)
        return path, result

    def test_exact_commit_replays_identical_candidate_bytes(self):
        head = self.git("rev-parse", "HEAD")
        a, first = self.run_builder("a.zip", "--expected-revision", head)
        b, second = self.run_builder("b.zip", "--expected-revision", head)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(a.read_bytes(), b.read_bytes())
        with ZipFile(a) as archive:
            report = json.loads(archive.read("BUILD-COHORT.json"))
            self.assertEqual(report["revision"], head)
            self.assertEqual(report["role"], "readonly-lab-static")
            self.assertIn(b'data-qfr-login-authority="external-unwired"', archive.read("web/index.html"))
            self.assertNotIn(b"data-qfr-login-authority", (self.root / WEB / "index.html").read_bytes())

    def test_publish_reuses_the_archive_that_was_checked(self):
        out = self.root / "checked.zip"
        # Inject a local write fault if the producer tries to write directly
        # to the final filename instead of publishing the checked archive.
        driver = """
import pathlib, runpy, sys, zipfile
builder, output = sys.argv[1:]
original = zipfile.ZipFile
writes = []
class CheckedZip(original):
    def __init__(self, file, mode="r", *args, **kwargs):
        super().__init__(file, mode, *args, **kwargs)
        self.final_target = mode == "x" and pathlib.Path(file) == pathlib.Path(output)
        if mode == "x":
            writes.append(pathlib.Path(file))
    def writestr(self, *args, **kwargs):
        if self.final_target:
            raise OSError("fixture: direct final file write interrupted")
        return super().writestr(*args, **kwargs)
zipfile.ZipFile = CheckedZip
sys.argv = [builder, output]
runpy.run_path(builder, run_name="__main__")
assert len(writes) == 1, writes
"""
        result = subprocess.run([sys.executable, "-c", driver, str(self.root/TOOL), str(out)],
                                cwd=self.root, capture_output=True, text=True)
        valid = False
        if out.exists():
            with ZipFile(out) as archive:
                valid = "MANIFEST.sha256" in archive.namelist() and archive.testzip() is None
        self.assertEqual((result.returncode, valid), (0, True), result.stderr)
        self.assertEqual(list(self.root.glob(".qfr-web-*")), [])

    def test_existing_archive_is_not_overwritten(self):
        out = self.root / "existing.zip"
        prior = b"previous candidate"
        out.write_bytes(prior)
        _, result = self.run_builder(out.name)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(out.read_bytes(), prior)
        self.assertEqual(list(self.root.glob(".qfr-web-*")), [])

    def test_expected_revision_rejects_another_checkout_before_output(self):
        out, result = self.run_builder("wrong.zip", "--expected-revision", "1"*40)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("checkout HEAD", result.stderr)

    def test_default_build_refuses_retired_web_route_before_output(self):
        html = self.root / WEB / "index.html"
        text = html.read_text()
        self.assertIn("</body>", text)
        html.write_text(text.replace("</body>", '<a href="/console-engine/">retired fixture</a></body>'))
        self.commit()
        out, result = self.run_builder("old-route.zip", optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("Known legacy transport remains", result.stderr)

    def test_default_build_refuses_retired_device_address_without_publishing_output(self):
        html = self.root / WEB / "index.html"
        markup = html.read_text()
        self.assertIn("</body>", markup)
        html.write_text(markup.replace("</body>", '<a href=/lock/devices>old fixture</a></body>'))
        head = self.commit()
        out, result = self.run_builder("retired-directory.zip", "--expected-revision", head, optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("web/index.html", result.stderr)
        self.assertIn("Known legacy transport remains", result.stderr)

    def test_default_build_checks_the_shipped_vector_asset_before_output(self):
        svg = self.root / WEB / "assets/avatar-placeholder.svg"
        svg.write_text('<svg xmlns="http://www.w3.org/2000/svg"><use href="/meshcentral/icon.svg#device"/></svg>')
        self.commit()
        out, result = self.run_builder("old-vector.zip", optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("web/assets/avatar-placeholder.svg", result.stderr)

    def test_compiled_python_keeps_role_gate(self):
        html = self.root / WEB / "index.html"
        html.write_text(html.read_text().replace('data-qfr-readonly-view="view-v1"',
                                                'data-qfr-readonly-view="unknown-fixture"'))
        self.commit()
        out, result = self.run_builder("invalid-role.zip", optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("read-only", result.stderr)

    def test_compiled_python_keeps_versioned_asset_check(self):
        assets = json.loads((self.root / WEB / "ASSETS.json").read_text())["files"]
        css = self.root / WEB / assets["app.css"]
        css.write_bytes(css.read_bytes() + b"\n/* changes require a matching versioned asset name */\n")
        self.commit()
        out, result = self.run_builder("invalid-asset.zip", optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(out.exists())
        self.assertIn("asset fingerprint", result.stderr)

if __name__ == "__main__":
    unittest.main(verbosity=2)

"""Exercise the candidate payload policy using non-installable ZIP fixtures."""
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

CHECK = Path(__file__).with_name("check-android-legacy-payload.py")


class AndroidLegacyPayloadTest(unittest.TestCase):
    def check_archive(self, *files):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "fixture.apk"
            with ZipFile(archive, "w") as out:
                out.writestr("AndroidManifest.xml", b"manifest fixture")
                out.writestr("classes.dex", b"not a real dex")
                for name, body in files:
                    out.writestr(name, body)
            return subprocess.run(
                [sys.executable, CHECK, archive], capture_output=True, text=True
            )

    def test_clean_runtime_and_historical_notice_are_not_release_checks(self):
        result = self.check_archive(
            ("assets/flutter_assets/help/index.html", b"<p>Device Help</p>"),
            ("assets/flutter_assets/help/main.mjs", b'const directory = "/license/api/qfcore/directory";'),
            ("assets/flutter_assets/NOTICE.txt", b"Historical name: MeshCentral"),
            ("resources.arsc", b"Current product resource"),
            ("assets/flutter_assets/help/icon.svg", b'<svg><use href="#help"/></svg>'),
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("not an installation or signing check", result.stdout)

    def test_large_runtime_member_uses_streaming_reads(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "fixture.apk"
            with ZipFile(archive, "w") as out:
                out.writestr("AndroidManifest.xml", b"manifest fixture")
                out.writestr("classes.dex", b"a" * (1024 * 1024 + 13))
            with patch.object(sys, "argv", [str(CHECK), str(archive)]), patch.object(
                ZipFile, "read", side_effect=AssertionError("do not load an entire APK member")
            ):
                runpy.run_path(str(CHECK), run_name="__main__")

    def test_marker_crossing_stream_boundary_is_still_reported(self):
        for encoding in ("ascii", "utf-16le", "utf-16be"):
            with self.subTest(encoding=encoding):
                name = "lib/arm64-v8a/libapp.so"
                body = b"a" * (1024 * 1024 - 3) + "MeshCentral".encode(encoding)
                result = self.check_archive((name, body))
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(name, result.stderr)
                self.assertIn("meshcentral", result.stderr)

    def test_runtime_files_report_known_old_transport(self):
        cases = (
            ("assets/flutter_assets/help/index.HTML", "MeshCentral", "ascii"),
            ("assets/flutter_assets/help/main.mjs", "/console-engine", "ascii"),
            ("assets/flutter_assets/help/site.css", "/console-engine", "ascii"),
            ("resources.arsc", "MeshCentral", "utf-16le"),
            ("res/raw/view.xhtml", "MeshCentral", "utf-16be"),
            ("res/raw/strings.xml", "MeshCentral", "utf-16be"),
            ("classes2.dex", "MeshCentral", "ascii"),
            ("classes2.dex", "/api/device/resolve", "ascii"),
            ("lib/arm64-v8a/libapp.so", "/api/device/presence", "utf-16le"),
            ("res/raw/strings.xml", "/lock/devices", "utf-16be"),
            ("assets/flutter_assets/help/icon.SVG", "/console-engine", "ascii"),
        )
        for name, marker, encoding in cases:
            with self.subTest(name=name, encoding=encoding):
                result = self.check_archive((name, marker.encode(encoding)))
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(name, result.stderr)
                self.assertIn(marker.lower(), result.stderr)


if __name__ == "__main__":
    unittest.main()

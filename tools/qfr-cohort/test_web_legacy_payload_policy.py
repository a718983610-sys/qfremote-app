"""Verify the defensive archive dependency gate with local isolated fixtures."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import warnings
from zipfile import ZipFile, ZIP_DEFLATED

CHECK = Path(__file__).with_name("check-web-legacy-payload.py")

class WebLegacyPayloadPolicy(unittest.TestCase):
    def test_known_root_reference_is_disallowed_but_historical_notes_are_not(self):
        with tempfile.TemporaryDirectory() as tmp:
            for target, accepted in (
                (b"/* MeshCentral historical note */", True),
                (b'<script src="/meshcentral"></script>', False),
                (b'<iframe src="/meshcentral?view=old"></iframe>', False),
                (b'<script src="/meshcentral-tools.js"></script>', True),
            ):
                with self.subTest(target=target):
                    archive = Path(tmp) / "fixture.zip"
                    with ZipFile(archive, "w") as out:
                        out.writestr("web/index.html", target)
                        out.writestr("web/app.js", b"'use strict';")
                    result = subprocess.run([sys.executable, CHECK, archive], capture_output=True, text=True)
                    self.assertEqual(result.returncode == 0, accepted, (result.stdout, result.stderr))

    def test_runtime_styles_and_configured_addresses_are_checked(self):
        cases = (
            ("web/site.css", b'@import "/console-engine/theme.css";', False),
            ("web/site.css", b'.scene{background:url(/meshcentral/assets/style.svg)}', False),
            ("web/router.mjs", b'export const socket="/control.ashx";', False),
            ("web/help.html", b'<iframe src="/console-engineering-help"></iframe>', True),
            ("web/help.html", b'<iframe src=/console-engine/legacy></iframe>', False),
            ("web/site.css", b'@import "/meshcentral-tools.css";', True),
            ("web/assets/diagram.svg", b'<use href="/meshcentral/icons.svg#old"/>', False),
            ("web/assets/diagram.svg", b'<svg><use href="#device"/></svg>', True),
            ("web/help.htm", b'<iframe src="/console-engine/help"></iframe>', False),
            ("web/help.xhtml", b'<iframe src="/console-engine/help"/>', False),
        )
        with tempfile.TemporaryDirectory() as tmp:
            for name, body, accepted in cases:
                with self.subTest(name=name, body=body):
                    archive = Path(tmp) / "fixture.zip"
                    with ZipFile(archive, "w") as out:
                        out.writestr("web/index.html", b'<!doctype html>')
                        out.writestr("web/app.js", b"'use strict';")
                        out.writestr(name, body)
                    result = subprocess.run([sys.executable, CHECK, archive], capture_output=True, text=True)
                    self.assertEqual(result.returncode == 0, accepted, (result.stdout, result.stderr))
                    if not accepted:
                        self.assertIn(name, result.stderr)

    def test_retired_device_routes_are_rejected_without_blocking_qfcore(self):
        cases = (
            ("web/app.js", b'fetch("/api/device/presence?node=fixture");', False),
            ("web/app.js", b'fetch("/license/api/relays");', False),
            ("web/app.js", b'fetch(`/api/device/resolve?node=${id}`);', False),
            ("web/help.html", b'<a href=/lock/devices#fixture>old</a>', False),
            ("web/site.css", b'.fixture{background:url(/lock/devices)}', False),
            ("web/app.js", b'fetch("/license/api/qfcore/directory");', True),
            ("web/app.js", b'fetch("/api/device/resolve-help");', True),
            ("web/help.html", b'<!-- Historic route /api/device/presence is retired -->', True),
        )
        for name, body, accepted in cases:
            with self.subTest(name=name, body=body), tempfile.TemporaryDirectory() as tmp:
                archive = Path(tmp) / "fixture.zip"
                with ZipFile(archive, "w") as out:
                    out.writestr("web/index.html", b'<!doctype html>')
                    out.writestr("web/app.js", body if name == "web/app.js" else b"'use strict';")
                    if name != "web/app.js":
                        out.writestr(name, body)
                result = subprocess.run([sys.executable, CHECK, archive], capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, accepted, (result.stdout, result.stderr))
                if not accepted:
                    self.assertIn(name, result.stderr)

    def test_clean_oversized_runtime_member_is_not_certified(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "fixture.zip"
            with ZipFile(archive, "w", compression=ZIP_DEFLATED) as out:
                out.writestr("web/index.html", b"<!doctype html>")
                out.writestr("web/app.js", b" " * (4 * 1024 * 1024 + 1))
            result = subprocess.run([sys.executable, CHECK, archive], capture_output=True, text=True, timeout=8)
            self.assertEqual(result.returncode, 1)
            self.assertIn("runtime member exceeds scan size limit", result.stderr)
            self.assertEqual(result.stdout, "")

    def test_duplicate_member_names_are_rejected_even_with_clean_contents(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "fixture.zip"
            with ZipFile(archive, "w") as out:
                out.writestr("web/index.html", b"<!doctype html>")
                out.writestr("web/app.js", b"'use strict';")
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    out.writestr("web/app.js", b"'use strict';")
            result = subprocess.run([sys.executable, CHECK, archive], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertIn("duplicate", result.stderr.lower())


if __name__ == "__main__":
    unittest.main()

"""Verify the defensive archive dependency gate with local isolated fixtures."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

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

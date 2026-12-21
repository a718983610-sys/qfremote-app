"""Only synthetic metadata and text; no executable IPA is built."""
import plistlib
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile, ZipInfo

CHECK = Path(__file__).with_name("check_ipa_legacy_account.py")
APP = "Payload/QFRemoteApple.app/"


class AppleArchiveScope(unittest.TestCase):
    def test_unrelated_members_rejected_and_expected_device_app_can_be_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name, accepted in (
                ("", True),
                ("notes/old-entry.txt", False),
                ("Payload/Extras/old-entry.txt", False),
                (APP + "resource-link", False),
                (APP + "resource.txt", True),
                (APP + "RESOURCE.TXT", False),
            ):
                with self.subTest(name=name):
                    out = Path(tmp) / "fixture.ipa"
                    with ZipFile(out, "w") as z:
                        z.writestr("Payload/", b"")
                        z.writestr(APP, b"")
                        z.writestr(APP+"Info.plist", plistlib.dumps({
                            "CFBundleExecutable":"QFRemoteApple", "CFBundleSupportedPlatforms":["iPhoneOS"],
                            "QFRProductSessionContract":"qfr.product-session.v1",
                        }))
                        z.writestr(APP+"QFRemoteApple", b"fixture, not executable")
                        if name.endswith("RESOURCE.TXT"):
                            z.writestr(APP+"resource.txt", b"fixture")
                        if name.endswith("resource-link"):
                            link=ZipInfo(name)
                            link.create_system=3
                            link.external_attr=(stat.S_IFLNK | 0o777) << 16
                            z.writestr(link, b"resource.txt")
                        elif name:
                            z.writestr(name, b"fixture")
                    outcome=subprocess.run([sys.executable, CHECK, out],capture_output=True,text=True)
                    self.assertEqual(outcome.returncode==0, accepted, (outcome.stdout,outcome.stderr))


if __name__ == "__main__":
    unittest.main()

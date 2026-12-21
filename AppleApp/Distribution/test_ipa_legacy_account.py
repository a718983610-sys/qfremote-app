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


    def test_only_one_device_app_with_unambiguous_file_tree(self):
        cases = (
            ("device", ["iPhoneOS"], b"non-executable fixture", {}, True),
            ("current directory", ["iPhoneOS"], b"/license/api/qfcore/directory", {}, True),
            ("retired resolve", ["iPhoneOS"], b"/api/device/resolve?fixture", {}, False),
            ("retired presence", ["iPhoneOS"], "/api/device/presence".encode("utf-16le"), {}, False),
            ("retired lock directory", ["iPhoneOS"], b"fixture",
             {"Assets.bundle/legacy": "/lock/devices".encode("utf-16be")}, False),
            ("bundle resource", ["iPhoneOS"], b"fixture", {"Assets.bundle/icon": b"asset"}, True),
            ("mixed platform", ["iPhoneOS", "iPhoneSimulator"], b"fixture", {}, False),
            ("platform string", "iPhoneOS", b"fixture", {}, False),
            ("empty executable", ["iPhoneOS"], b"", {}, False),
            ("directory executable", ["iPhoneOS"], None, {"QFRemoteApple/": b""}, False),
            ("nested app", ["iPhoneOS"], b"fixture", {"Watch/Extra.app/Info.plist": b"data"}, False),
            ("extension", ["iPhoneOS"], b"fixture", {"PlugIns/Other.appex/Info.plist": b"data"}, False),
            ("file and child", ["iPhoneOS"], b"fixture", {"ASSET": b"file", "Asset/image": b"child"}, False),
        )
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "fixture.ipa"
            for description, platforms, executable, members, accepted in cases:
                with self.subTest(description=description):
                    with ZipFile(out, "w") as z:
                        z.writestr(APP+"Info.plist", plistlib.dumps({
                            "CFBundleExecutable": "QFRemoteApple",
                            "CFBundleSupportedPlatforms": platforms,
                            "QFRProductSessionContract": "qfr.product-session.v1",
                        }))
                        if executable is not None:
                            z.writestr(APP+"QFRemoteApple", executable)
                        for name, data in members.items():
                            z.writestr(APP+name, data)
                    outcome = subprocess.run([sys.executable, CHECK, out], capture_output=True, text=True)
                    self.assertEqual(outcome.returncode == 0, accepted, (outcome.stdout, outcome.stderr))


if __name__ == "__main__":
    unittest.main()

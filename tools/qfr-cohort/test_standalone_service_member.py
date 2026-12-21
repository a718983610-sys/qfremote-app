"""Regression tests for the exact installable units in an independent candidate."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import warnings
from zipfile import ZipFile

CHECK = Path(__file__).with_name("check-standalone-service-member.py")
SOURCE = CHECK.parents[2] / "server/product-session"
REGULAR = "server/product-session/qfremote-product-session.service"
ISOLATED = "server/product-session/qfremote-product-session-isolated-web.service"


class StandaloneServiceMember(unittest.TestCase):
    def test_approved_units_and_fail_closed_rejections_even_with_python_optimized(self):
        allowed = [(name,(SOURCE/Path(name).name).read_text()) for name in (REGULAR, ISOLATED)]
        with tempfile.TemporaryDirectory() as tmp:
            for label, extra, accept in (
                ("exact", [], True),
                ("runtime-imports-retired-module", [("server/product-session/gateway.cjs", "require('../meshcentral/server.js');")], False),
                ("runtime-imports-bare-retired-package", [("server/product-session/gateway.cjs", "require('meshcentral');")], False),
                ("runtime-imports-retired-package-subpath", [("server/product-session/gateway.mjs", "import 'meshcentral/submodule';")], False),
                ("systemd-depends-on-retired-service", [(REGULAR, allowed[0][1]+"\n[Unit]\nAfter=network.target meshcentral.service\n")], False),
                ("runtime-uses-retired-route", [("server/product-session/gateway.cjs", "const p = '/api/device/presence';")], False),
                ("runtime-mentions-unrelated-name", [("server/product-session/gateway.cjs", "const p = '/license/api/qfcore/directory';")], True),
                ("negative-test-and-docs", [("server/product-session/standalone.test.cjs", "reject('/control.ashx');"), ("README.zh-CN.md", "No meshcentral.service")], True),
                ("extra-unit", [("server/product-session/compat.service", "[Unit]")], False),
                ("old-runtime", [("server/meshcentral/bootstrap.js", "unused")], False),
                ("wrong-launcher", [(REGULAR, "ExecStart=/bin/false")], False),
                ("path-traversal", [("server/product-session/../ext/bootstrap.js","unused")], False),
                ("duplicate", [allowed[0]], False),
            ):
                with self.subTest(label=label):
                    rows = allowed[1:] if label in {"wrong-launcher","systemd-depends-on-retired-service"} else allowed
                    archive=Path(tmp)/"test.zip"
                    with ZipFile(archive,"w") as zipfile, warnings.catch_warnings():
                        warnings.simplefilter("ignore",UserWarning)
                        for name,data in rows+extra:
                            zipfile.writestr(name,data)
                    result=subprocess.run([sys.executable,"-O",CHECK,archive],capture_output=True,text=True)
                    self.assertEqual(result.returncode==0,accept,(result.stdout,result.stderr))

    def test_required_service_confinement_remains_enabled(self):
        sources = {name:(SOURCE/Path(name).name).read_text() for name in (REGULAR, ISOLATED)}
        cases = (
            (REGULAR, "DynamicUser=yes", "DynamicUser=no"),
            (REGULAR, "ProtectSystem=strict", "ProtectSystem=full"),
            (REGULAR, "PrivateDevices=yes", ""),
            (ISOLATED, "NoNewPrivileges=yes", "NoNewPrivileges=no"),
            (ISOLATED, "ProtectHome=yes", "ProtectHome=no"),
            (ISOLATED, "WorkingDirectory=/opt/qfremote-product-session", "WorkingDirectory=/opt"),
            (ISOLATED, "PrivateTmp=yes", "PrivateTmp=yes\nPrivateTmp=no"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            archive=Path(tmp)/"test.zip"
            for changed, original, replacement in cases:
                with self.subTest(unit=changed, setting=original):
                    self.assertIn(original, sources[changed])
                    with ZipFile(archive, "w") as out:
                        for name, text in sources.items():
                            out.writestr(name, text.replace(original, replacement, 1) if name==changed else text)
                    result=subprocess.run([sys.executable,"-O",CHECK,archive],capture_output=True,text=True)
                    self.assertEqual(result.returncode,1,(result.stdout,result.stderr))
                    self.assertIn("service confinement",result.stderr)

    def test_duplicate_commit_manifest_entries_are_not_silently_collapsed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            archive=root/'test.zip'
            with ZipFile(archive,'w') as z:
                for member in (REGULAR,ISOLATED):
                    z.writestr(member,(SOURCE/Path(member).name).read_bytes())
                for name in ('COMMIT.txt','TREE.txt','MANIFEST.sha256','README.zh-CN.md'):
                    z.writestr(name,'fixture')
            manifest=root/'files.txt'
            manifest.write_text(REGULAR+'\n'+ISOLATED+'\n')
            command=[sys.executable,'-O',CHECK,archive,'--manifest',manifest]
            good=subprocess.run(command,capture_output=True,text=True)
            self.assertEqual(good.returncode,0,good.stderr)
            manifest.write_text(REGULAR+'\n'+ISOLATED+'\n'+ISOLATED+'\n')
            bad=subprocess.run(command,capture_output=True,text=True)
            self.assertEqual(bad.returncode,1,(bad.stdout,bad.stderr))
            self.assertIn('duplicate commit manifest entry',bad.stderr)

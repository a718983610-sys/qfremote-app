"""Source contract for manually selecting verified Android package metadata."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()


class AndroidSelectableVersion(unittest.TestCase):
    def test_only_currently_read_package_versions_are_selectable(self):
        self.assertIn("bool _hasInstalledVersion = false;", UI)
        read = UI.split("Future<void> _readInstalledVersion()", 1)[1].split("@override", 1)[0]
        self.assertIn("_hasInstalledVersion = false;", read)
        self.assertIn("_hasInstalledVersion = name != fallback || code != fallback;", read)
        self.assertRegex(UI, re.compile(
            r"if \(_installedVersionText case final version\?\)\s*"
            r"if \(_hasInstalledVersion\) \.\.\.\[\s*"
            r"Semantics\(liveRegion: true, child: SelectableText\(version\)\)"))
        self.assertIn("Semantics(liveRegion: true, child: Text(version))", UI)

    def test_explanation_limits_scope_and_read_does_not_write_clipboard(self):
        self.assertIn("可长按复制此行，只含版本和构建号，不含账号或设备编号。", UI)
        read = UI.split("Future<void> _readInstalledVersion()", 1)[1].split("@override", 1)[0]
        self.assertIn("'本机安装版本：$name；构建号：$code。'", read)
        self.assertNotRegex(read, r"Clipboard|_officialHelpAddress|_officialAndroidReleaseAddress|launchUrl")
        self.assertIn("invokeMethod<Object?>('app.readInstalledVersion')", read)


if __name__ == "__main__":
    unittest.main(verbosity=2)

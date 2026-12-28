"""Checks Android local package metadata presentation and staging; no native run."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()
ACTIVITY_PATH = ROOT / "android-app/android/app/src/main/kotlin/com/qfremote/android/MainActivity.kt"
ACTIVITY = ACTIVITY_PATH.read_text()


class AndroidInstalledVersion(unittest.TestCase):
    def test_bridge_reads_only_the_current_package_without_any_caller_supplied_target(self):
        self.assertIn('"app.readInstalledVersion" ->', ACTIVITY)
        branch = ACTIVITY.split('"app.readInstalledVersion" ->', 1)[1].split('"icon.setPro"', 1)[0]
        self.assertIn("packageManager.getPackageInfo(packageName, 0)", branch)
        self.assertIn("versionName", branch)
        self.assertIn("longVersionCode", branch)
        self.assertNotIn("call.argument", branch)
        self.assertNotIn("startActivity", branch)

    def test_timeout_explains_that_the_local_read_can_be_retried(self):
        read = UI.split("Future<void> _readInstalledVersion()", 1)[1].split("@override", 1)[0]
        self.assertIn("_canRetryInstalledVersion = !bridgeMissing && !_hasInstalledVersion;", read)
        self.assertIn("bridgeMissing = true;", read)
        self.assertIn("读取超时，可点“$_retryInstalledVersionLabel”", read)
        button = UI.split("focusNode: _installedVersionFocus", 1)[1].split("if (_installedVersionText", 1)[0]
        self.assertRegex(button, r"_canRetryInstalledVersion\s*\? _retryInstalledVersionLabel\s*:\s*'查看本机安装版本'")
        dismiss = UI.split("void _dismissInstalledVersion()", 1)[1].split("Widget _publicCopyAction", 1)[0]
        self.assertIn("_canRetryInstalledVersion = false;", dismiss)
        self.assertIn("_installedVersionFocus.requestFocus()", dismiss)

    def test_screen_only_reads_on_user_request_and_does_not_fill_missing_values_from_the_website(self):
        self.assertIn("Future<void> _readInstalledVersion()", UI)
        self.assertRegex(UI, r"onPressed: _readingInstalledVersion\s*\? null\s*:\s*_readInstalledVersion")
        method = UI.split("Future<void> _readInstalledVersion()", 1)[1].split("@override", 1)[0]
        self.assertIn("invokeMethod<Object?>('app.readInstalledVersion')", method)
        self.assertIn("if (!mounted) return;", method)
        self.assertIn("reply is Map<Object?, Object?> ? reply : null", method)
        self.assertIn("未读取", method)
        self.assertNotRegex(method, r"qfremote\.top|3\.0\.0|_openHelp|Navigator")
        self.assertIn("Semantics(liveRegion: true, child: Text(version))", UI)
        profile = (ROOT / "tools/qfr-cohort/android-product/files.txt").read_text().splitlines()
        self.assertIn(ACTIVITY_PATH.relative_to(ROOT / "android-app").as_posix(), profile)
        self.assertIn("lib/ui/product_session_unavailable.dart", profile)


if __name__ == "__main__":
    unittest.main(verbosity=2)

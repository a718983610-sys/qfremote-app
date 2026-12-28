"""Verifies staged Android version-guide source, not Flutter runtime."""
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()
DOWNLOAD = (ROOT / "website/official/download/index.html").read_text()


class DownloadPage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.android = 0

    def handle_starttag(self, tag, attrs):
        if tag == "article" and dict(attrs).get("id") == "android":
            self.android += 1


class AndroidReleaseHelpAddress(unittest.TestCase):
    def test_product_unavailable_page_has_its_own_static_release_address(self):
        self.assertIn("https://qfremote.top/download/#android", UI)
        self.assertIn("https://qfremote.top/help/#contact", UI)
        self.assertRegex(UI, re.compile(
            r"if \(widget\.product\)\s+_manualReleaseGuide\(theme\)"))
        parser = DownloadPage()
        parser.feed(DOWNLOAD)
        self.assertEqual(parser.android, 1)

    def test_release_disclosure_uses_a_wrap_friendly_local_action_without_opening(self):
        self.assertIn("Widget _manualReleaseGuide(ThemeData theme)", UI)
        guide = UI.split("Widget _manualReleaseGuide(ThemeData theme)", 1)[1]
        for part in ("Size(48, 48)", "VisualDensity.standard", "SizedBox", "SelectableText(",
                     "_officialAndroidReleaseAddress", "不代表本机版本",
                     "不会自动下载或更新", "收起 Android 版本、更新与卸载指引地址"):
            self.assertIn(part, guide)
        self.assertNotRegex(guide, r"MethodChannel|Clipboard|_openHelp|Navigator|launchUrl")
        toggle = UI.split("void _toggleReleaseGuide()", 1)[1].split("void _closeReleaseGuide()", 1)[0]
        self.assertIn("onPressed: _toggleReleaseGuide", guide)
        self.assertIn("_showReleaseGuide = !_showReleaseGuide", toggle)

    def test_release_footer_closes_only_that_guide_and_returns_to_its_heading(self):
        guide = UI.split("Widget _manualReleaseGuide(ThemeData theme)", 1)[1].split("final class ProductDirectoryHelp", 1)[0]
        self.assertIn("onPressed: _closeReleaseGuide", guide)
        self.assertIn("收起此处 Android 指引地址", guide)
        action = UI.split("void _closeReleaseGuide()", 1)[1].split("Widget _manualReleaseGuide", 1)[0]
        self.assertIn("_toggleReleaseGuide();", action)
        self.assertIn("_releaseGuideFocus.requestFocus();", action)
        self.assertIn("Scrollable.ensureVisible", action)
        self.assertNotRegex(action, r"Clipboard|MethodChannel|_openHelp|Navigator|launchUrl|_readInstalledVersion")

    def test_update_failure_action_is_separate_and_clears_its_receipt(self):
        guide = UI.split("Widget _manualReleaseGuide(ThemeData theme)", 1)[1]
        self.assertIn("https://qfremote.top/download/#upgrade-android", UI)
        self.assertIn('id="upgrade-android"', DOWNLOAD)
        toggle = UI.split("void _toggleReleaseGuide()", 1)[1].split("void _closeReleaseGuide()", 1)[0]
        for address in ("_officialAndroidReleaseAddress", "_officialAndroidRemovalAddress", "_officialAndroidUpdateAddress"):
            self.assertIn("_copyReceiptAddress == " + address, toggle)
        self.assertNotIn("_copyAttempt = null", toggle)
        self.assertIn("_publicCopyAction(_officialAndroidUpdateAddress, '复制 Android 更新排查地址')", guide)
        self.assertIn("_publicCopyReceipt(_officialAndroidUpdateAddress)", guide)
        self.assertIn("Android 更新失败排查", guide)

    def test_download_failure_keeps_users_on_android_recovery(self):
        self.assertIn("https://qfremote.top/download/#android-download-recovery", UI)
        self.assertIn('id="android-download-recovery"', DOWNLOAD)
        toggle = UI.split("void _toggleReleaseGuide()", 1)[1].split("void _closeReleaseGuide()", 1)[0]
        self.assertIn("_copyReceiptAddress == _officialAndroidDownloadRecoveryAddress", toggle)
        self.assertIn("_publicCopyReceipt(_officialAndroidDownloadRecoveryAddress)", UI)
        self.assertIn("复制 Android 下载恢复地址", UI)
        self.assertIn("校验不符时不要安装", UI)


if __name__ == "__main__":
    unittest.main(verbosity=2)

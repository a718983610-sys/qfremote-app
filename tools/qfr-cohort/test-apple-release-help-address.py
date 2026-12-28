"""Source contract only for Apple's public release-status fallback."""
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PANEL = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()
NATIVE = PANEL.split("private struct NativeReadOnlyPanel: View", 1)[1]
NO_SERVICE = NATIVE.split("if !model.configured {", 1)[1].split("} else {", 1)[0]


class DownloadPage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.apple = 0

    def handle_starttag(self, tag, attrs):
        if tag == "article" and dict(attrs).get("id") == "apple":
            self.apple += 1


class AppleReleaseHelpAddress(unittest.TestCase):
    def test_release_fallback_is_only_in_unconfigured_panel_and_uses_existing_url(self):
        self.assertIn('URL(string: "https://qfremote.top/download/#apple")', NO_SERVICE)
        self.assertIn('Link(destination: releaseStatus)', NO_SERVICE)
        self.assertRegex(NO_SERVICE, re.compile(
            r'manualHelpAddress\(releaseStatus, copyTitle: "复制 Apple 端发布状态地址",\s*'
            r'disclosureTitle: "手动查看 Apple 端发布地址"\)'))
        self.assertEqual(NATIVE.count('manualHelpAddress(releaseStatus'), 1)
        page = DownloadPage()
        page.feed((ROOT / "website/official/download/index.html").read_text())
        self.assertEqual(page.apple, 1)

    def test_unavailable_screen_has_distinct_update_and_manual_address(self):
        self.assertIn('URL(string: "https://qfremote.top/download/#upgrade-apple")', NO_SERVICE)
        self.assertIn('Link(destination: updateGuide)', NO_SERVICE)
        self.assertIn('manualHelpAddress(updateGuide, copyTitle: "复制 Apple 更新与续签排查地址"', NO_SERVICE)
        self.assertIn("不会安装、续签或更新", NO_SERVICE)
        self.assertIn('id="upgrade-apple"', (ROOT / "website/official/download/index.html").read_text())

    def test_shared_fallback_discloses_clear_name_and_announces_only_the_copied_address(self):
        manual = NATIVE.split("private func manualHelpAddress", 1)[1].split("private func directoryActionLabel", 1)[0]
        self.assertIn('disclosureTitle: String = "浏览器打不开？"', manual)
        self.assertIn("directoryActionLabel(disclosureTitle)", manual)
        self.assertIn("UIPasteboard.general.setItems(", manual)
        self.assertIn("[[UTType.plainText.identifier: url.absoluteString]]", manual)
        self.assertIn("options: [.localOnly: true]", manual)
        self.assertNotIn("UIPasteboard.general.string", manual)
        self.assertIn("if copiedHelpAddress == url", manual)
        self.assertIn('Text("已请求复制官方地址。")', manual)
        self.assertIn('argument: "已请求复制官方地址。"', manual)
        self.assertNotRegex(manual, r"openURL\(|model\.(pick|refreshDevices)\(")

if __name__ == "__main__":
    unittest.main(verbosity=2)

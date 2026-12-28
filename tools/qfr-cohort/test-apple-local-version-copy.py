"""Source check for Apple Settings version-only local copying."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT / "AppleApp/Sources/AccountScreens.swift").read_text()
PANEL = ACCOUNT.split("struct LocalClientVersionPanel: View", 1)[1].split(
    "struct DeviceEntitlementPanel: View", 1
)[0]


class LocalVersionCopy(unittest.TestCase):
    def test_local_version_details_are_collapsible_without_hiding_official_guides(self):
        self.assertIn("@State private var showVersionDetails = false", PANEL)
        details, downstream = PANEL.split("DisclosureGroup(isExpanded: $showVersionDetails)", 1)[1].split("if let releasePage = releaseURL", 1)
        self.assertIn('Text(showVersionDetails ? "收起本机版本" : "查看本机安装版本")', details)
        self.assertIn('if !expanded { requestedVersionCopy = false }', details)
        self.assertIn('.onChange(of: showVersionDetails)', details)
        self.assertIn('Text("已请求复制本机版本信息。")', details)
        self.assertNotIn('已请求复制本机版本信息。', downstream.split('private func copyVersion', 1)[0])
        self.assertIn('Link(destination: releasePage)', downstream)
        self.assertIn('Link(destination: removalGuide)', downstream)
        self.assertIn('showVersionDetails = false', downstream)

    def test_version_and_release_have_independent_footer_close_actions(self):
        details, release = PANEL.split("DisclosureGroup(isExpanded: $showVersionDetails)", 1)[1].split("if let releasePage = releaseURL", 1)
        self.assertIn('Text("收起此处本机版本")', details)
        self.assertIn('closeLocalVersionHelp(.version)', details)
        self.assertIn('.accessibilityFocused($versionHelpHeadingFocus, equals: .version)', details)
        self.assertIn('DisclosureGroup(isExpanded: $showReleaseAddresses)', release)
        self.assertIn('Text("收起此处 Apple 指引地址")', release)
        self.assertIn('closeLocalVersionHelp(.release)', release)
        self.assertIn('.accessibilityFocused($versionHelpHeadingFocus, equals: .release)', release)
        action = PANEL.split("private func closeLocalVersionHelp(", 1)[1].split("private func versionRow",1)[0]
        self.assertIn('case .version: showVersionDetails = false', action)
        self.assertIn('case .release: showReleaseAddresses = false', action)
        self.assertIn('versionHelpHeadingFocus = target', action)
        self.assertNotRegex(action, r'copyVersion|UIPasteboard|openURL|Bundle|model\.')

    def test_explicit_action_copies_the_same_displayed_fields(self):
        self.assertIn('let installedVersion = bundleValue("CFBundleShortVersionString")', PANEL)
        self.assertIn('let buildNumber = bundleValue("CFBundleVersion")', PANEL)
        self.assertIn('versionRow("安装版本", value: installedVersion)', PANEL)
        self.assertIn('versionRow("构建号", value: buildNumber)', PANEL)
        self.assertIn('Text("复制本机版本信息")', PANEL)
        self.assertIn("copyVersion(installedVersion: installedVersion, buildNumber: buildNumber)", PANEL)
        self.assertIn('.disabled(installedVersion == "未读取" && buildNumber == "未读取")', PANEL)

    def test_only_verified_version_rows_can_be_manually_selected(self):
        helper = PANEL.split("private func versionRow(", 1)[1].split("private func copyVersion", 1)[0]
        self.assertIn('.fixedSize(horizontal: false, vertical: true)', helper)
        missing, known = helper.split('if value == "未读取"', 1)[1].split('else', 1)
        self.assertNotIn('.textSelection', missing)
        self.assertIn('.textSelection(.enabled)', known)
        self.assertIn('只可长按手动复制已读取的字段。', PANEL)
        self.assertIn('没有读到可复制的版本信息。', PANEL)

    def test_missing_metadata_offers_manual_update_address_at_read_result(self):
        details = PANEL.split("DisclosureGroup(isExpanded: $showVersionDetails)", 1)[1].split("if let releasePage = releaseURL", 1)[0]
        marker = 'if installedVersion == "未读取", buildNumber == "未读取", let updateGuide = updateURL'
        self.assertIn(marker, details)
        fallback = details.split(marker, 1)[1].split("Button {", 1)[0]
        self.assertIn('两项都未读取，请按原样记录', fallback)
        self.assertIn('Apple 更新与续签排查地址', fallback)
        self.assertIn('Text(updateGuide.absoluteString)', fallback)
        self.assertIn('.textSelection(.enabled)', fallback)
        self.assertNotRegex(fallback, r'Link\(|openURL|copyVersion|UIPasteboard|showReleaseAddresses\s*=')
        self.assertIn('.disabled(installedVersion == "未读取" && buildNumber == "未读取")', details)

    def test_copy_does_not_claim_clipboard_readback_confirmation(self):
        self.assertIn('已请求复制本机版本信息。', PANEL)
        self.assertNotIn('已复制本机版本信息。', PANEL)
        self.assertNotRegex(PANEL, r'UIPasteboard\.general\.(string|items|hasStrings)\b')
        self.assertIn('只可长按手动复制已读取的字段。', PANEL)

    def test_clipboard_payload_is_version_only_and_local(self):
        self.assertIn("private func copyVersion", PANEL)
        method = PANEL.split("private func copyVersion", 1)[1].split("private func bundleValue", 1)[0]
        self.assertIn(r'let text = "QFRemote 安装版本：\(installedVersion)\n构建号：\(buildNumber)"', method)
        self.assertIn("UIPasteboard.general.setItems(", method)
        self.assertIn("[[UTType.plainText.identifier: text]]", method)
        self.assertIn("options: [.localOnly: true]", method)
        self.assertIn("UIAccessibility.post(notification: .announcement", method)
        self.assertNotRegex(method, r"URLSession|ShareLink|openURL|Bundle|UIDevice|model\.")
        self.assertIn("只复制版本和构建号，不含账号或设备编号。", PANEL)

if __name__ == "__main__":
    unittest.main(verbosity=2)

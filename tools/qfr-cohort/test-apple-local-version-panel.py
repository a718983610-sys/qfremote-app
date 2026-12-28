"""Apple Settings version source contract; no SwiftUI/IPA runtime claim."""
import plistlib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT / "AppleApp/Sources/AccountScreens.swift").read_text()
NAV = (ROOT / "AppleApp/Sources/RootNavigation.swift").read_text()


class LocalAppleVersion(unittest.TestCase):
    def test_settings_shows_local_version_without_requirements_for_account_or_network(self):
        self.assertIn("if section == .settings { LocalClientVersionPanel() }", NAV)
        self.assertIn("struct LocalClientVersionPanel: View", ACCOUNT)
        panel = ACCOUNT.split("struct LocalClientVersionPanel: View", 1)[1].split(
            "struct DeviceEntitlementPanel: View", 1
        )[0]
        self.assertIn('Text("本机应用版本")', panel)
        self.assertIn(".accessibilityAddTraits(.isHeader)", panel)
        self.assertIn('bundleValue("CFBundleShortVersionString")', panel)
        self.assertIn('bundleValue("CFBundleVersion")', panel)
        self.assertIn("Bundle.main.object(forInfoDictionaryKey: key)", panel)
        self.assertIn('return "未读取"', panel)
        self.assertNotRegex(panel, r"EnvironmentObject|URLSession|model\.|Task\s*\{|3\.0\.0")

    def test_release_is_a_separate_explicit_official_link_and_not_an_update_claim(self):
        self.assertIn("struct LocalClientVersionPanel: View", ACCOUNT)
        panel = ACCOUNT.split("struct LocalClientVersionPanel: View", 1)[1].split(
            "struct DeviceEntitlementPanel: View", 1
        )[0]
        self.assertIn('URL(string: "https://qfremote.top/download/#apple")', panel)
        self.assertIn("Link(destination: releasePage)", panel)
        self.assertIn("不判断本机是否需要更新", panel)
        self.assertIn(r'.range(of: #"\A[0-9]+(?:\.[0-9]+){0,2}\z"#, options: .regularExpression)', panel)
        with (ROOT / "AppleApp/Resources/Info.plist").open("rb") as f:
            info = plistlib.load(f)
        self.assertEqual(info["CFBundleShortVersionString"], "$(MARKETING_VERSION)")
        self.assertEqual(info["CFBundleVersion"], "$(CURRENT_PROJECT_VERSION)")


class MissingLocalVersion(unittest.TestCase):
    def test_a_missing_local_version_does_not_use_the_website_as_a_substitute(self):
        root = Path(__file__).resolve().parents[2]
        source = (root / 'AppleApp/Sources/AccountScreens.swift').read_text()
        self.assertIn('如果本机版本未读取，请勿用官网发布版本替代', source)


if __name__ == "__main__":
    unittest.main(verbosity=2)

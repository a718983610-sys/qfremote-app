"""Source-only contract for direct Apple account recovery navigation."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT/"AppleApp/Sources/AccountScreens.swift").read_text()
NAVIGATION = (ROOT/"AppleApp/Sources/RootNavigation.swift").read_text()
ACCOUNT_PANEL = ACCOUNT.split("struct AccountPanel: View",1)[1].split("private struct OfficialSafari",1)[0]
DEVICES = ACCOUNT.split("struct DeviceEntitlementPanel: View",1)[1].split("struct LifecyclePanel: View",1)[0]


class AppleDeviceAccountReturn(unittest.TestCase):
    def test_unverified_directory_has_local_action_in_both_navigation_layouts(self):
        self.assertIn("if let openAccount", DEVICES)
        self.assertIn("Button(action: openAccount)", DEVICES)
        self.assertIn("前往登录页核对账号", DEVICES)
        self.assertIn("前往账号帮助", DEVICES)
        self.assertIn("minHeight: 44", DEVICES)
        self.assertNotIn("model.refresh()", DEVICES)
        phone = NAVIGATION.split("struct PhoneNavigation: View",1)[1].split("struct PadWorkspace: View",1)[0]
        pad = NAVIGATION.split("struct PadWorkspace: View",1)[1].split("enum NativeDirectoryTopAnchor",1)[0]
        self.assertIn("NavigationStack(path: $path)", phone)
        self.assertIn("path.append(.signIn)", phone)
        self.assertIn("self.selection = .signIn", pad)
        self.assertIn("DeviceEntitlementPanel(openAccount: openAccount)", NAVIGATION)

    def test_public_help_dismissal_does_not_revalidate_the_account(self):
        self.assertIn(".sheet(item: $webDestination) { destination in", ACCOUNT_PANEL)
        self.assertNotIn("onDismiss:", ACCOUNT_PANEL)
        self.assertEqual(ACCOUNT_PANEL.count("await model.refresh()"),1)
        self.assertIn("重新核对账号与设备", ACCOUNT_PANEL)


if __name__ == "__main__":
    unittest.main(verbosity=2)

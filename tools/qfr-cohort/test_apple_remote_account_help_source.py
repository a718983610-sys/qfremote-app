"""Source-only checks for the unconfigured Apple remote-view help action."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
NAV = (ROOT / "AppleApp/Sources/RootNavigation.swift").read_text()
REMOTE = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()


class RemoteAccountHelp(unittest.TestCase):
    def test_unconfigured_read_only_view_has_a_local_help_route(self):
        self.assertIn("RemotePanel(assembly: dependencies, openAccount: openAccount)", NAV)
        self.assertIn("openAccount: openAccount)", REMOTE)
        branch = REMOTE.split("if !model.configured {", 1)[1].split("if let releaseStatus", 1)[0]
        self.assertIn("if let openAccount", branch)
        self.assertIn("Button(action: openAccount)", branch)
        self.assertIn('directoryActionLabel("前往账号帮助")', branch)
        self.assertIn("此入口不会登录、绑定设备或开启连接", branch)
        self.assertNotIn("model.refreshDevices", branch)
        self.assertIn(".frame(maxWidth: .infinity, minHeight: 44", REMOTE.split("private func directoryActionLabel", 1)[1])

    def test_ipad_account_switch_does_not_inherit_previous_scroll_identity(self):
        pad = NAV.split("struct PadWorkspace", 1)[1].split("enum NativeDirectoryTopAnchor", 1)[0]
        self.assertIn("self.selection = .signIn", pad)
        self.assertIn(".id(selection)", pad)


if __name__ == "__main__":
    unittest.main()

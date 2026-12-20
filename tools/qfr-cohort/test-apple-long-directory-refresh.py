"""Checks the SwiftUI source contract, not runtime or host connection."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PANEL = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()
NATIVE = PANEL.split("private struct NativeReadOnlyPanel: View", 1)[1]
MAIN = NATIVE.split("private var verifiedDeviceDirectory", 1)[0]


class AppleLongDirectoryRefresh(unittest.TestCase):
    def test_bottom_refresh_only_after_a_long_active_directory_and_outside_device_group(self):
        self.assertRegex(MAIN, re.compile(
            r"else if model\.busy \|\| model\.picture != nil \{[\s\S]*?"
            r"\} else \{[\s\S]*?verifiedDeviceDirectory\s*\}\s*"
            r"if scene == \.active && model\.devices\.count >= 8 \{\s*"
            r'directoryRefreshButton\(title: "重新核对上述设备"\)\s*'
            r'\.accessibilityHint\("只刷新设备列表，不会开启查看。"\)\s*\}'))
        group = NATIVE.split("private var verifiedDeviceDirectory", 1)[1].split(
            "private func directoryRefreshButton", 1)[0]
        self.assertNotIn("model.refreshDevices()", group)
        self.assertIn("ForEach(model.devices)", group)

    def test_header_and_footer_use_the_same_directory_action(self):
        self.assertIn("directoryRefreshButton(title: model.directoryFeedback.refreshTitle)", MAIN)
        self.assertIn("private func directoryRefreshButton", NATIVE)
        helper = NATIVE.split("private func directoryRefreshButton", 1)[1].split("private func officialHelp", 1)[0]
        self.assertIn("Button { model.refreshDevices() }", helper)
        self.assertIn("directoryActionLabel(title)", helper)
        self.assertNotRegex(helper, r"model\.(pick|stop)\(|Link\(|openURL\(")

if __name__ == "__main__":
    unittest.main(verbosity=2)

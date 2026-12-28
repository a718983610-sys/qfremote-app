"""Structure contract for the Apple list. UI and VoiceOver need Xcode/device."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PANEL = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()
NATIVE = PANEL.split("private struct NativeReadOnlyPanel: View", 1)[1]
STATE = (ROOT / "AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift").read_text()


class AppleDirectorySemantics(unittest.TestCase):
    def test_rows_have_a_nonempty_directory_section_and_navigable_heading(self):
        self.assertRegex(NATIVE, re.compile(
            r"if !model\.devices\.isEmpty \{\s*verifiedDeviceDirectory\s*\}"))
        self.assertIn("private var verifiedDeviceDirectory: some View", NATIVE)
        section = NATIVE.split("private var verifiedDeviceDirectory: some View", 1)[1].split("private func officialHelp", 1)[0]
        self.assertRegex(section, re.compile(
            r'Text\("已核对的设备"\)[\s\S]*?\.accessibilityAddTraits\(\.isHeader\)[\s\S]*?ForEach\(model\.devices\)'))
        self.assertIn(".accessibilityElement(children: .contain)", section)

    def test_group_does_not_combine_individual_control_names(self):
        self.assertIn("private var verifiedDeviceDirectory: some View", NATIVE)
        section = NATIVE.split("private var verifiedDeviceDirectory: some View", 1)[1].split("private func officialHelp", 1)[0]
        self.assertIn("Button { model.pick(device) }", section)
        self.assertIn("ProductDirectoryFeedback.deviceRow(name: device.label, id: device.id)", section)
        self.assertIn(".accessibilityLabel(Text(verbatim: row.accessibilityLabel))", section)
        self.assertNotIn(".accessibilityElement(children: .combine)", section)
        self.assertIn('accessibilityLabel: "只读查看，\\(name)，\\(identifier)"', STATE)

    def test_directory_help_has_a_local_return_without_refreshing(self):
        help_block = NATIVE.split("let guide = model.directoryFeedback.directoryFailureGuideURL", 1)[1].split("if !model.devices.isEmpty", 1)[0]
        self.assertIn('directoryActionLabel("回到设备列表开头")', help_block)
        self.assertIn('Button { scrollToDirectoryTop() }', help_block)
        self.assertIn('只返回设备核对状态，不会刷新或开启查看。', help_block)
        self.assertNotRegex(help_block, r'model\.(refreshDevices|pick|stop)\(')

if __name__ == "__main__":
    unittest.main(verbosity=2)

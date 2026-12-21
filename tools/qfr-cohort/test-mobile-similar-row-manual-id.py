"""Source-only checks that selecting a verified ID doesn't invoke viewing."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]

class ManualDeviceID(unittest.TestCase):
    def test_android_selection_is_separate_from_the_remote_row_action(self):
        s = (ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
        row = s.split('Widget _directoryDeviceRow(',1)[1].split('@override',1)[0]
        self.assertIn('SelectableText(device.id, textDirection: TextDirection.ltr)',row)
        manual = row.split('return Column(',1)[1]
        self.assertIn('action,',manual)
        self.assertIn('ExpansionTile(',manual)
        self.assertIn("'核对或复制编号'",manual)
        self.assertIn("semanticsLabel: '核对或复制编号：${device.label}，$identifier'",manual)
        self.assertIn('手动复制',manual)
        self.assertIn('不会连接设备',manual)
        self.assertIn('不要公开分享',manual)
        self.assertNotIn('_begin(',manual)

    def test_android_last_view_device_can_verify_id_even_without_a_name_collision(self):
        s = (ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
        row = s.split('Widget _directoryDeviceRow(',1)[1].split('@override',1)[0]
        self.assertIn('previous.device.sameScope(device)', row)
        self.assertIn('if (!similarName && returnHint == null) return action;', row)
        self.assertIn("key: ValueKey('qfr-native-id-disclosure-${device.id}')", row)

    def test_apple_nonduplicate_id_controls_are_opt_in_and_reset(self):
        native = (ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()
        self.assertIn('@State private var showAllDeviceIDControls = false', native)
        directory = native.split('private var verifiedDeviceDirectory: some View', 1)[1].split('private func directoryRefreshButton', 1)[0]
        self.assertIn('Toggle("为所有设备显示编号核对入口", isOn: $showAllDeviceIDControls)', directory)
        self.assertIn('if hasSimilarName || showAllDeviceIDControls {', directory)
        self.assertIn('if next != .active {\n                showAllDeviceIDControls = false', native)
        self.assertIn('.onChange(of: model.busy) { if $0 { showAllDeviceIDControls = false } }', native)

    def test_apple_selection_is_not_nested_in_the_view_button(self):
        s = (ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()
        row = s.split('ForEach(model.devices)',1)[1].split('private func directoryRefreshButton',1)[0]
        manual = row.split('if hasSimilarName || showAllDeviceIDControls {\n                        DisclosureGroup',1)[1]
        self.assertIn('Text(verbatim: device.id)',manual)
        self.assertIn('.textSelection(.enabled)',manual)
        self.assertIn('} label: {',manual)
        self.assertIn('Text("核对或复制编号")',manual)
        self.assertIn('.accessibilityLabel(Text(verbatim: row.idDisclosureAccessibilityLabel))',manual)
        state = (ROOT/'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()
        self.assertIn('idDisclosureAccessibilityLabel: "核对或复制编号：\\(name)，\\(identifier)"',state)
        self.assertIn('手动复制',manual)
        self.assertIn('不会连接设备',manual)
        self.assertIn('不要公开分享',manual)
        self.assertNotIn('model.pick(',manual)

if __name__ == '__main__':
    unittest.main(verbosity=2)

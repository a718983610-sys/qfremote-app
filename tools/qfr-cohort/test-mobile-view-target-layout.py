"""Source assertions for native selection summary and numbered identity."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileTargetLayout(unittest.TestCase):
    def test_android_heading_name_and_identifier_render_separately(self):
        a=ANDROID.split("key: const ValueKey('qfr-current-view-target')",1)[1].split('if (image != null)',1)[0]
        self.assertTrue("Text('所选设备'" in a)
        self.assertIn('currentTarget.label,', a)
        self.assertIn('softWrap: true', a)
        self.assertIn("fontFamily: 'monospace'", a)
        self.assertIn('excludeSemantics: true', a)
        self.assertIn('设备编号：${currentTarget.id}', a)

    def test_apple_preserves_identity_in_combined_accessibility_group(self):
        a=APPLE.split('if scene == .active, let target = model.viewTarget {',1)[1].split('if scene == .active, let picture',1)[0]
        self.assertTrue('Text("所选设备")' in a)
        self.assertIn('Text(verbatim: target.label)', a)
        self.assertIn('Text(verbatim: "设备编号：\\(target.id)")', a)
        self.assertIn('.lineLimit(nil)', a)
        self.assertIn('.accessibilityElement(children: .combine)', a)


if __name__ == '__main__':
    unittest.main(verbosity=2)

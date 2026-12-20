"""Source checks: mark lookalike names only as UI, never as device identity."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()
STATE = (ROOT / 'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()


class MobileSimilarRows(unittest.TestCase):
    def test_android_marks_only_named_collisions_in_loaded_rows(self):
        self.assertTrue('Set<String> get _similarDeviceNames' in ANDROID)
        self.assertIn('code >= 0xff01 && code <= 0xff5e', ANDROID)
        self.assertIn('duplicateNames.contains(_deviceNameKey(device.label))', ANDROID)
        self.assertIn('if (nameHint != null) Text(nameHint)', ANDROID)
        self.assertIn('enabled ? () => unawaited(_begin(device)) : null', ANDROID)

    def test_duplicate_warning_describes_the_user_check_on_both_platforms(self):
        for source in (ANDROID,STATE):
            self.assertIn('核对完整设备编号', source)
            self.assertIn('不能只凭名称', source)

    def test_apple_uses_its_existing_width_fold_for_the_row_marker(self):
        self.assertTrue('public static func similarNameKeys(' in STATE)
        self.assertIn('.folding(options: [.caseInsensitive, .widthInsensitive]', STATE)
        self.assertIn('duplicateNames.contains(ProductDirectoryFeedback.deviceNameKey(device.label))', APPLE)
        self.assertIn('if hasSimilarName {', APPLE)
        self.assertIn('Button { model.pick(device) }', APPLE)


if __name__ == '__main__':
    unittest.main(verbosity=2)

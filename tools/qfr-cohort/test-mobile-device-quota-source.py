"""Verify native labels distinguish device records, quotas, and unverified values."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
A = (ROOT/'android-app/lib/ui/license_section.dart').read_text()
M = (ROOT/'android-app/lib/core/license.dart').read_text()
I = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
D = I.split('struct DeviceEntitlementPanel:',1)[1].split('struct LifecyclePanel:',1)[0]


class MobileQuota(unittest.TestCase):
    def test_android_only_formats_complete_account_quota(self):
        self.assertTrue('final bool slotsVerified;' in M)
        self.assertIn("slots.containsKey('pcMax')", M)
        self.assertIn("slots.containsKey('mobileMax')", M)
        self.assertIn("me?.slotsVerified != true", A)
        self.assertIn("设备名额尚未核对", A)
        self.assertIn("移动设备", A)

    def test_native_view_directories_name_the_displayed_count_only(self):
        android = (ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
        apple = (ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()
        self.assertIn('当前显示 ${_devices.length} 台', android)
        self.assertIn(r'当前显示 \(model.devices.count) 台', apple)
        self.assertIn('不是账号设备总数，也不代表套餐名额', android)
        self.assertIn('不是账号设备总数，也不代表套餐名额', apple)

    def test_apple_names_record_count_and_shared_limit_separately(self):
        self.assertTrue('设备记录：\\(devices.count) 台' in D)
        self.assertIn('记录数量不是套餐名额', D)
        self.assertIn('移动共享名额', D)
        self.assertIn('尚未核对设备清单', D)


if __name__ == '__main__':
    unittest.main(verbosity=2)

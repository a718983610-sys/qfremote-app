"""Native source check: enrollment is unavailable, not pending staff approval."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
A = (ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
I = (ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()


class NativeEnrollmentCopy(unittest.TestCase):
    def test_android_empty_directory_only_offers_the_existing_setup_guide(self):
        a=A.split('if (_devices.isEmpty)',1)[1].split('if (_devices.isNotEmpty',1)[0]
        self.assertIn('3.0 自助登记暂未开放',a)
        self.assertTrue('开放后由设备拥有者自行选择权限，不需要站长审批' in a)
        self.assertIn('_firstDeviceGuideAddress',a)
        self.assertNotIn('_begin(',a)

    def test_apple_labels_future_self_service_without_changing_the_gate(self):
        a=I.split('if scene == .active, let hint = model.directoryFeedback.emptyNextStep {',1)[1].split('directoryRefreshButton(title:',1)[0]
        self.assertIn('3.0 自助登记暂未开放',a)
        self.assertTrue('开放后由设备拥有者自行选择权限，不需要站长审批' in a)
        self.assertIn('Link(destination: guide)',a)
        self.assertNotIn('model.pick',a)


if __name__ == '__main__':
    unittest.main(verbosity=2)

"""Source coverage for Android local close and Apple VoiceOver terminal status."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileViewReturn(unittest.TestCase):
    def test_android_close_retains_local_result_only_for_the_attempted_device(self):
        branch = ANDROID.split('final cancelled = _view;', 1)[1].split('child: Text(closeViewLabel)', 1)[0]
        self.assertTrue('本机画面已关闭，可再次选择此设备。' in branch)
        self.assertIn('device: cancelled.device', branch)
        self.assertIn('waitingForFirstFrame', branch)
        self.assertIn('previous.device.sameScope(device)', ANDROID)
        self.assertIn('_forgetView();', branch)

    def test_apple_announces_only_a_foreground_view_failure(self):
        self.assertTrue('.onChange(of: model.viewRetrySuggested)' in APPLE)
        section = APPLE.split('.onChange(of: model.viewRetrySuggested)',1)[1].split('.onChange(of:account.busy)',1)[0]
        self.assertIn('guard retry, scene == .active, UIAccessibility.isVoiceOverRunning', section)
        self.assertIn('UIAccessibility.post(notification: .announcement, argument: model.message)', section)
        self.assertIn('viewRetrySuggested = operation != .directory', APPLE)


if __name__ == '__main__':
    unittest.main(verbosity=2)

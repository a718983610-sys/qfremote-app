"""Source coverage for Android local close and Apple VoiceOver terminal status."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileViewReturn(unittest.TestCase):
    def test_android_close_retains_local_result_only_for_the_attempted_device(self):
        branch = ANDROID.split('final cancelled = _view;', 1)[1].split('child: Text(closeViewLabel)', 1)[0]
        self.assertIn('本机画面已关闭，可手动选择此设备。', branch)
        self.assertIn('不会自动重新连接', branch)
        self.assertIn('device: cancelled.device', branch)
        self.assertIn('waitingForFirstFrame', branch)
        self.assertIn('previous.device.sameScope(device)', ANDROID)
        self.assertIn('_forgetView();', branch)
        self.assertIn('不会撤销设备授权', branch)

    def test_apple_separates_voluntary_stop_from_revoked_authority(self):
        branch = APPLE.split('func stop(_ reason:',1)[1].split('func cancelDirectoryRefresh()',1)[0]
        self.assertIn('case .explicit = reason', branch)
        self.assertIn('不会撤销设备授权', branch)
        self.assertIn('原设备授权已失效', branch)
        self.assertEqual(branch.count('不会自动重新连接'), 2)
        revoked = branch.split('else if case .revoked = reason', 1)[1].split('else if case .explicit', 1)[0]
        self.assertIn('请重新核对设备', revoked)
        self.assertIn('不代表设备已删除或解绑', revoked)
        self.assertIn('directoryFeedback.refreshTitle', revoked)
        self.assertIn('不会自动打开旧画面', revoked)
        self.assertIn('directoryRefreshButton(title: model.directoryFeedback.refreshTitle)', APPLE)
        self.assertNotIn('不会撤销设备授权', revoked)

    def test_apple_announces_only_a_foreground_view_failure(self):
        self.assertTrue('.onChange(of: model.viewRetrySuggested)' in APPLE)
        section = APPLE.split('.onChange(of: model.viewRetrySuggested)',1)[1].split('.onChange(of:account.busy)',1)[0]
        self.assertIn('guard retry, scene == .active, UIAccessibility.isVoiceOverRunning', section)
        self.assertIn('UIAccessibility.post(notification: .announcement, argument: model.message)', section)
        self.assertIn('viewRetrySuggested = operation != .directory', APPLE)


if __name__ == '__main__':
    unittest.main(verbosity=2)

"""Source checks for first-frame versus post-frame failure copy."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()
COPY = (ROOT / 'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()


class MobileStreamEndMessages(unittest.TestCase):
    def test_apple_snapshots_presented_phase_before_retiring_the_stream(self):
        receive = APPLE.split('private func receive(', 1)[1].split('func canPresent(', 1)[0]
        capture = 'let showedFrame = self.lifecycle.phase == .viewing'
        self.assertIn(capture, receive)
        self.assertLess(receive.index(capture), receive.index('self.lifecycle.didFail(id.attempt)'))
        self.assertIn('self.failMessage(operation, streamEndedAfterFrame: showedFrame)', receive)
        self.assertIn('streamEndMessage(showedFrame: showedFrame)', APPLE)
        self.assertIn('只读画面已关闭。', COPY)
        self.assertIn('未收到可显示的首帧。', COPY)
        self.assertIn('不会自动重开画面', COPY)

    def test_android_failed_stream_keeps_login_recheck_but_describes_first_frame(self):
        end = ANDROID.split('void _end(', 1)[1].split('void _returnToSignInAfterDirectoryFailure', 1)[0]
        self.assertLess(end.index('final noFrameWasShown = _firstAt == null;'), end.index('_forgetView();'))
        failed = end.split('if (failed) {', 1)[1].split('\n    } else {', 1)[0]
        self.assertIn('_logout();', failed)
        self.assertIn('if (noFrameWasShown)', failed)
        self.assertIn('未显示画面。请重新登录核对授权，再选择设备。', failed)
        self.assertIn('画面已关闭，请重新登录核对授权', failed)


if __name__ == '__main__':
    unittest.main(verbosity=2)

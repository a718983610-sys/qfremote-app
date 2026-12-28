"""Check row-level view return copy and its lifetime; no Flutter runtime."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
ROW = UI.split('Widget _directoryDeviceRow(',1)[1].split('Widget build(',1)[0]


class AndroidViewReturn(unittest.TestCase):
    def test_feedback_is_scoped_to_the_selected_device(self):
        self.assertTrue('final previous = _rowOutcome;' in ROW)
        self.assertIn('previous.device.sameScope(device)', ROW)
        self.assertIn('hint: blockedHint ?? returnHint', ROW)
        self.assertIn('if (returnHint != null) Text(returnHint)', ROW)
        self.assertIn('设备和网络正常后，可再次选择此设备。', UI)
        self.assertIn('已取消查看，可手动选择此设备。不会撤销设备授权，也不会自动重新连接。', UI)
        self.assertIn('QfrNativeOpen(', UI)

    def test_normal_end_after_a_frame_leaves_manual_retry_on_the_same_device(self):
        end = UI.split('void _end(', 1)[1].split('void _returnToSignInAfterDirectoryFailure', 1)[0]
        shown = end.split('if (!noFrameWasShown) {', 1)[1].split('} else {', 1)[0]
        self.assertIn('_rowOutcome = (', shown)
        self.assertIn('device: attempt.device', shown)
        self.assertIn('本次查看已结束，可手动选择此设备。', shown)
        self.assertIn('不会自动重新连接', shown)
        self.assertNotIn('_begin(', shown)

    def test_first_frame_end_and_timeout_name_manual_selection(self):
        end = UI.split('void _end(', 1)[1].split('void _returnToSignInAfterDirectoryFailure', 1)[0]
        self.assertIn('等待首帧超时，未打开画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。', end)
        self.assertIn('未收到首帧，未显示画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。', end)

    def test_previous_attempt_feedback_clears_when_leaving_that_context(self):
        for a,b in [
            ('Future<void> _begin(', 'void _closeView('),
            ('Future<void> _nextPage(', 'bool _mayView('),
            ('void _logout(', 'void didChangeAppLifecycleState('),
            ('void didChangeAppLifecycleState(', 'void dispose('),
        ]:
            section=UI.split(a,1)[1].split(b,1)[0]
            self.assertTrue('_rowOutcome = null;' in section,a)


if __name__ == '__main__':
    unittest.main(verbosity=2)

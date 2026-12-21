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

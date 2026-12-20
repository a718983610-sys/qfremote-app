"""Source checks only; the Flutter widget fixture requires a Flutter runner."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
ROW = UI.split('Widget _directoryDeviceRow(',1)[1].split('Widget build(',1)[0]


class AndroidActiveDeviceRow(unittest.TestCase):
    def test_blocked_row_names_the_action_available_in_each_phase(self):
        self.assertTrue('final closeViewLabel = waitingForFirstFrame' in UI)
        self.assertIn("? '取消查看' : '停止查看'", UI)
        self.assertIn('child: Text(closeViewLabel)', UI)
        self.assertIn('_directoryDeviceRow(device, closeViewLabel)', UI)
        self.assertIn('请先点“$closeViewLabel”，再选择设备。', ROW)

    def test_hint_does_not_add_any_open_action_to_disabled_rows(self):
        self.assertIn('final enabled = _view == null;', ROW)
        self.assertIn('enabled ? () => unawaited(_begin(device)) : null', ROW)
        self.assertTrue('hint: blockedHint' in ROW)
        self.assertIn('onTap: open', ROW)
        self.assertIn('if (blockedHint != null) Text(blockedHint)', ROW)


if __name__ == '__main__':
    unittest.main(verbosity=2)

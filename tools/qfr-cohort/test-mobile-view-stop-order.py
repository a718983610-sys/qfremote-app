"""Source ordering and touch targets for the native viewing stop action."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileStopOrder(unittest.TestCase):
    def test_android_cancel_or_stop_precedes_identity_and_large_frame(self):
        a=ANDROID.split('Widget build(BuildContext context) {',1)[1]
        self.assertLess(a.index('child: Text(closeViewLabel)'),a.index("key: const ValueKey('qfr-current-view-target')"))
        self.assertLess(a.index('child: Text(closeViewLabel)'),a.index('if (image != null)'))
        a=a.split('if (_view != null || _park != null)',1)[1].split('if (currentTarget != null)',1)[0]
        self.assertIn('minimumSize: const Size(48, 48)', a)
        self.assertIn('width: double.infinity', a)
        self.assertIn('_forgetView();', a)

    def test_apple_cancel_or_stop_precedes_identity_and_frame(self):
        a=APPLE.split('private struct NativeReadOnlyPanel: View',1)[1]
        b=a.index('directoryActionLabel(model.waitingToShowView')
        self.assertLess(b,a.index('let target = model.viewTarget'))
        self.assertLess(b,a.index('let picture = model.picture'))
        self.assertIn('Button(role: .cancel) { model.stop() }', a)
        self.assertIn('minHeight: 44', a)


if __name__ == '__main__':
    unittest.main(verbosity=2)

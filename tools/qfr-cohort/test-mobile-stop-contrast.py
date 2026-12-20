"""Source assertions for the two native accessibility contrast modes."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileStopContrast(unittest.TestCase):
    def test_android_exit_reuses_platform_palette_and_stateful_focus_outline(self):
        self.assertTrue('final highContrast = MediaQuery.highContrastOf(context);' in ANDROID)
        self.assertIn('foregroundColor: exitInk', ANDROID)
        self.assertIn('states.contains(WidgetState.focused)', ANDROID)
        self.assertIn('BorderSide(color: exitInk, width:', ANDROID)
        self.assertIn('minimumSize: const Size(48, 48)', ANDROID)

    def test_apple_high_contrast_exit_outline_does_not_consume_taps(self):
        a=APPLE.split('private struct NativeReadOnlyPanel: View',1)[1]
        self.assertTrue('@Environment(\\.colorSchemeContrast)' in a)
        a=a.split('Button(role: .cancel) { model.stop() }',1)[1].split('if model.waitingToShowView {',1)[0]
        self.assertIn('if colorSchemeContrast == .increased', a)
        self.assertIn('.strokeBorder(Color.primary, lineWidth: 2)', a)
        self.assertIn('.allowsHitTesting(false)', a)
        self.assertIn('.accessibilityHidden(true)', a)


if __name__ == '__main__':
    unittest.main(verbosity=2)

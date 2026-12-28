"""Source contracts for closing public help. This does not execute Flutter or SwiftUI."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
DART = (ROOT / 'android-app/lib/ui/product_session_unavailable.dart').read_text()
SWIFT = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobilePublicHelpClose(unittest.TestCase):
    def test_android_footer_returns_to_existing_manual_help_toggle(self):
        self.assertIn('focusNode: _manualHelpFocus,', DART)
        self.assertIn('_manualHelpFocus.dispose()', DART)
        self.assertIn("child: const Text('收起此处帮助地址')", DART)
        action = DART.split('void _closeManualHelp()', 1)[1].split('Future<void> _copyHelpAddress()', 1)[0]
        self.assertIn('_toggleManualHelp();', action)
        self.assertIn('_manualHelpFocus.requestFocus();', action)
        self.assertIn('Scrollable.ensureVisible', action)
        self.assertNotRegex(action, r'Clipboard|MethodChannel|launchUrl|_openHelp\(')

    def test_apple_footer_closes_just_its_own_address_and_targets_its_own_heading(self):
        disclosure = SWIFT.split('private func manualHelpAddress(', 1)[1].split('private func directoryActionLabel(', 1)[0]
        self.assertIn('expandedHelpAddresses.remove(url)', disclosure)
        self.assertIn('if copiedHelpAddress == url { copiedHelpAddress = nil }', disclosure)
        self.assertIn('expansion.wrappedValue = false', disclosure)
        self.assertIn('manualHelpHeadingFocus = url', disclosure)
        self.assertIn('.accessibilityFocused($manualHelpHeadingFocus, equals: url)', disclosure)
        self.assertEqual(disclosure.count('UIPasteboard.general.setItems('), 1)
        close = disclosure.split('expansion.wrappedValue = false', 1)[1].split('.buttonStyle(.bordered)', 1)[0]
        self.assertNotRegex(close, r'openURL|model\.|UIPasteboard')


if __name__ == '__main__':
    unittest.main(verbosity=2)

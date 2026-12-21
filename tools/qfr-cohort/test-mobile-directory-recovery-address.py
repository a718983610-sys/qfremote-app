"""Static assertions only: no Flutter build, SwiftUI execution or device claim."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
URL = 'https://qfremote.top/help/#directory-recovery'
DART = (ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
UNAVAILABLE = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
SWIFT = (ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()
FEEDBACK = (ROOT/'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()

class PublicDirectoryRecovery(unittest.TestCase):
    def test_android_has_selectable_instructions_without_web_or_native_actions(self):
        widget = UNAVAILABLE.split('final class ProductDirectoryHelp', 1)[1]
        self.assertIn(URL, widget)
        self.assertRegex(widget, r'SelectableText\(\s*_address')
        self.assertIn('不会重新连接或提交反馈', widget)
        self.assertNotRegex(widget, r'MethodChannel|Navigator|launchUrl|Clipboard\.setData')
        self.assertIn('if (widget.product) const ProductDirectoryHelp(),', UNAVAILABLE)

    def test_android_and_apple_also_offer_network_triage_without_retrying(self):
        url = 'https://qfremote.top/help/#network-recovery'
        widget = UNAVAILABLE.split('final class ProductDirectoryHelp', 1)[1]
        self.assertIn(url, widget)
        self.assertRegex(widget, r'SelectableText\(\s*_networkGuide')
        self.assertNotRegex(widget, r'Clipboard|MethodChannel|Navigator|launchUrl')
        branch = SWIFT.split('let guide = model.directoryFeedback.directoryFailureGuideURL', 1)[1]
        branch = branch.split('if !model.devices.isEmpty', 1)[0]
        self.assertIn(url, branch)
        self.assertIn('Link(destination: networkGuide)', branch)
        self.assertIn('manualHelpAddress(networkGuide', branch)
        self.assertNotRegex(branch, r'model\.refreshDevices\(|model\.pick\(')
        self.assertIn('id="network-recovery"', (ROOT/'website/official/help/index.html').read_text())

    def test_android_only_shows_native_guide_for_a_directory_problem(self):
        self.assertIn('_firstDirectoryUnconfirmed = checkingFirstDirectory;', DART)
        self.assertIn('_auth = true;\n    _firstDirectoryUnconfirmed = false;', DART)
        self.assertIn('bool firstDirectoryUnconfirmed = false', DART)
        self.assertIn('_status = notice;\n    _firstDirectoryUnconfirmed = firstDirectoryUnconfirmed;', DART)
        self.assertRegex(DART, r'if \(_front && !_auth && _firstDirectoryUnconfirmed\)\s+const ProductDirectoryHelp\(')
        self.assertRegex(DART, r'_directoryNotice == _directoryTimeoutNotice \|\|\s*_directoryNotice == _directoryInterruptedNotice\)\)\s+const ProductDirectoryHelp\(')

    def test_apple_reuses_one_location_for_browser_and_manual_fallback(self):
        match = re.search(r'public var directoryFailureGuideURL: URL\? \{(.*?)\n    \}', FEEDBACK, re.S)
        self.assertIsNotNone(match)
        self.assertIn('guard offersOfficialFailureHelp else { return nil }', match[1])
        self.assertIn(URL, match[1])
        branch = SWIFT.split('let guide = model.directoryFeedback.directoryFailureGuideURL', 1)[1]
        self.assertIn('Link(destination: guide)', branch[:1000])
        self.assertIn('manualHelpAddress(guide, copyTitle: "复制设备目录排查地址"', branch[:1000])
        self.assertNotIn('AccountWebDestination.feedback', branch[:branch.index('if !model.devices.isEmpty')])
        self.assertIn('id="directory-recovery"', (ROOT/'website/official/help/index.html').read_text())

    def test_apple_stopped_directory_has_local_recovery_without_a_failure_claim(self):
        match = re.search(r'public var directoryStoppedGuideURL: URL\? \{(.*?)\n    \}', FEEDBACK, re.S)
        self.assertIsNotNone(match)
        self.assertIn('guard self == .cancelled || self == .interrupted else { return nil }', match[1])
        self.assertIn('https://qfremote.top/help/#directory-recovery', match[1])
        self.assertRegex(SWIFT, r'model\.directoryFeedback\.directoryFailureGuideURL\s*\?\? model\.directoryFeedback\.directoryStoppedGuideURL')
        hint = FEEDBACK.split('public var retryAccessibilityHint: String?', 1)[1].split('public var refreshTitle:', 1)[0]
        self.assertRegex(hint, r'case \.interrupted: return "[^"]*不会开启远程查看。')


if __name__ == '__main__':
    unittest.main(verbosity=2)

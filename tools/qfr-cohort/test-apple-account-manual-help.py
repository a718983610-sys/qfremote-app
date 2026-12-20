"""Source-only assertions for local Apple account-help fallback."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
PANEL = ACCOUNT.split('struct AccountPanel: View', 1)[1].split('private struct OfficialSafari', 1)[0]
URLS = (ROOT/'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()

class ManualAppleAccountHelp(unittest.TestCase):
    def test_public_guide_rows_select_the_same_fixed_urls_as_normal_browser_entry(self):
        self.assertIn('manualAccountHelp', PANEL)
        manual = PANEL.split('private var manualAccountHelp: some View', 1)[1]
        self.assertIn('DisclosureGroup(isExpanded: $showManualAccountHelp)', manual)
        self.assertIn('ForEach([AccountWebDestination.recovery, .closure, .feedback])', manual)
        self.assertIn('if let url = destination.url', manual)
        self.assertIn('Text(verbatim: url.absoluteString)', manual)
        self.assertIn('.textSelection(.enabled)', manual)
        self.assertNotRegex(manual, r'model\.|OfficialSafari|webDestination\s*=|openURL\(')
        for anchor in ['account-recovery', 'account-closure', 'contact']:
            self.assertIn(f'target.fragment = "{anchor}"', URLS)

    def test_copy_is_user_initiated_local_and_receipt_belongs_to_selected_row(self):
        self.assertIn('private var manualAccountHelp: some View', PANEL)
        manual = PANEL.split('private var manualAccountHelp: some View', 1)[1]
        self.assertRegex(manual, r'Button\s*\{\s*UIPasteboard\.general\.setItems\(')
        self.assertIn('[[UTType.plainText.identifier: url.absoluteString]]', manual)
        self.assertIn('options: [.localOnly: true]', manual)
        self.assertIn('if copiedAccountHelp == destination', manual)
        self.assertIn('if !expanded { copiedAccountHelp = nil }', manual)
        self.assertIn('UIAccessibility.post(notification: .announcement', manual)

if __name__ == '__main__':
    unittest.main(verbosity=2)

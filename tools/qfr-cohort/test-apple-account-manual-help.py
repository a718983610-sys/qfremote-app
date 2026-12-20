"""Source-only assertions for local Apple account-help fallback."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
PANEL = ACCOUNT.split('struct AccountPanel: View', 1)[1].split('private struct OfficialSafari', 1)[0]
URLS = (ROOT/'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()

class ManualAppleAccountHelp(unittest.TestCase):
    def test_browser_handoffs_are_clear_and_keep_a_readable_touch_target(self):
        actions = PANEL.split('ForEach(AccountWebDestination.allCases)', 1)[1].split('manualAccountHelp', 1)[0]
        self.assertIn('Text(destination.title)', actions)
        self.assertIn('.multilineTextAlignment(.leading)', actions)
        self.assertIn('.fixedSize(horizontal: false, vertical: true)', actions)
        self.assertIn('frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)', actions)
        self.assertIn('.contentShape(Rectangle())', actions)
        self.assertIn('到网页注册账号', URLS)
        self.assertIn('到网页购买密钥', URLS)
        self.assertIn('打开网页前会清空此处输入的密码', PANEL)
        self.assertIn('if model.account == nil && model.configured', PANEL)
        self.assertIn('password = ""\n                    webDestination = destination', actions)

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

    def test_close_returns_to_account_help_and_never_repeats_copy(self):
        summary = PANEL.split('private var manualAccountHelp: some View', 1)[1].split('private func manualAccountHelpRow', 1)[0]
        self.assertIn('Text("收起账号帮助地址")', summary)
        self.assertIn('showManualAccountHelp = false', summary)
        self.assertIn('accountHelpHeadingFocused = true', summary)
        self.assertIn('.accessibilityFocused($accountHelpHeadingFocused)', summary)
        self.assertNotRegex(summary, r'UIPasteboard|URLSession|openURL')

    def test_copy_is_user_initiated_local_and_receipt_belongs_to_selected_row(self):
        self.assertIn('private var manualAccountHelp: some View', PANEL)
        manual = PANEL.split('private var manualAccountHelp: some View', 1)[1]
        self.assertRegex(manual, r'Button\s*\{\s*UIPasteboard\.general\.setItems\(')
        self.assertIn('[[UTType.plainText.identifier: url.absoluteString]]', manual)
        self.assertIn('options: [.localOnly: true]', manual)
        self.assertIn('if copiedAccountHelp == url', manual)
        self.assertIn('if !expanded { copiedAccountHelp = nil }', manual)
        self.assertIn('UIAccessibility.post(notification: .announcement', manual)

if __name__ == '__main__':
    unittest.main(verbosity=2)

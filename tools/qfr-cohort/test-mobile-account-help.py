"""Source checks only: neither a native build nor a password-recovery test."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
URL = 'https://qfremote.top/help/#account-recovery'

class AccountHelp(unittest.TestCase):
    def test_android_keeps_an_explicit_selectable_read_only_address(self):
        s = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertIn(URL, s)
        self.assertIn('SelectableText(_officialAccountRecoveryAddress)', s)
        self.assertIn('这里不会重置密码', s)
        self.assertNotIn('TextField(', s)

    def test_apple_routes_to_instructions_not_directly_to_an_appeal(self):
        s = (ROOT/'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()
        self.assertIn('return "查看账号恢复说明"', s)
        self.assertIn('target.fragment = "account-recovery"', s)
        self.assertNotIn('case .recovery: target.path = "/appeal"', s)
        v = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        self.assertIn('只打开说明，不会重置密码。', v)
        self.assertIn('password = ""\n                    webDestination = destination', v)

    def test_android_exposes_a_separate_login_service_help_topic(self):
        s = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertIn('https://qfremote.top/help/#login-service-unavailable', s)
        self.assertIn("title: const Text('登录服务不可用')", s)
        self.assertIn('SelectableText(_officialLoginServiceAddress)', s)
        self.assertIn("_publicCopyAction(_officialLoginServiceAddress, '复制登录服务排查地址')", s)
        self.assertIn('_onHelpTopicExpanded(expanded, _officialLoginServiceAddress)', s)
        self.assertIn('_publicCopyReceipt(_officialLoginServiceAddress)', s)

    def test_apple_offers_service_help_as_a_separate_local_copy_row(self):
        service = (ROOT/'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()
        self.assertIn('https://qfremote.top/help/#login-service-unavailable', service)
        s = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        manual = s.split('private var manualAccountHelp: some View',1)[1].split('private struct OfficialSafari',1)[0]
        self.assertIn('AccountWebDestination.loginServiceHelpURL', manual)
        self.assertIn('manualAccountHelpRow(title: "登录服务不可用", url: serviceHelp)', manual)
        self.assertIn('if copiedAccountHelp == url', manual)
        self.assertIn('options: [.localOnly: true]', manual)
        self.assertNotRegex(manual, r'openURL\(|OfficialSafari|URLSession')

if __name__ == '__main__':
    unittest.main()

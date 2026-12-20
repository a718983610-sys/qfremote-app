"""Source-only contract for read-only early-access account closure guidance."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
URL = 'https://qfremote.top/help/#account-closure'

class PublicAccountClosureHelp(unittest.TestCase):
    def test_android_only_exposes_a_static_selectable_address(self):
        ui = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertIn(URL, ui)
        block = ui.split("title: const Text('账户注销说明'),", 1)[1].split("title: const Text('权益与到期说明'),", 1)[0]
        self.assertIn('SelectableText(_officialClosureAddress)', block)
        self.assertIn('不会启动冷静期', block)
        self.assertIn('说明不是受理回执', block)
        self.assertIn('15 天', block)
        self.assertNotRegex(block, r'MethodChannel|TextField\(|Navigator|http\.')

    def test_apple_routes_to_public_help_only(self):
        urls = (ROOT/'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()
        section = urls.split('public var url:', 1)[1].split('case .closure:', 1)[1].split('case .feedback:', 1)[0]
        self.assertIn('target.host = "qfremote.top"', section)
        self.assertIn('target.path = "/help/"', section)
        self.assertIn('target.fragment = "account-closure"', section)
        self.assertNotIn('query', section)
        ui = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        self.assertIn('只打开说明，不会提交或撤回注销。', ui)
        self.assertIn('注销说明不是受理回执', ui)
        self.assertIn('15 天冷静期只是计划', ui)

if __name__ == '__main__':
    unittest.main(verbosity=2)

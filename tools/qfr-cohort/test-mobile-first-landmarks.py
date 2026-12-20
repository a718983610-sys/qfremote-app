"""Source-only checks for usable heading navigation before signing in."""
from pathlib import Path
import unittest
import re

ROOT = Path(__file__).resolve().parents[2]

class FirstLandmarks(unittest.TestCase):
    def test_android_local_help_has_a_heading_before_actions(self):
        s = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertRegex(s, re.compile(
            r"Semantics\(\s*header: true,\s*child: Text\(\s*'帮助与反馈',"
            r".*?child: const Text\('查看官方反馈说明'\)", re.S))

    def test_apple_account_actions_have_a_heading_before_browser_handoffs(self):
        s = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        self.assertRegex(s, re.compile(
            r'Text\("账号帮助与官方入口"\).*?\.accessibilityAddTraits\(\.isHeader\)'
            r'\s*ForEach\(AccountWebDestination\.allCases\)', re.S))

if __name__ == '__main__':
    unittest.main(verbosity=2)

"""Source checks; no assertion that real billing or signing is connected."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
DESTINATION = 'https://qfremote.top/help/#expiry-next-steps'

class EntitlementHelp(unittest.TestCase):
    def test_android_does_not_infer_expiry_from_unavailable_connection(self):
        s = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertIn(DESTINATION, s)
        self.assertIn('连接尚未核对不代表会员已过期', s)
        self.assertIn('SelectableText(_officialEntitlementHelpAddress)', s)

    def test_apple_local_signing_and_account_entitlement_keep_distinct_guidance(self):
        s = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        section = s.split('struct LifecyclePanel:',1)[1].split('struct MembershipComparisonPanel:',1)[0]
        self.assertIn('签名：未核验。两套有效期独立。', section)
        self.assertIn('未核对不代表已过期', section)
        self.assertIn(DESTINATION, section)
        self.assertIn('查看权益与到期说明', section)

    def test_apple_expiry_help_has_a_manual_local_copy_path(self):
        s = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        section = s.split('struct LifecyclePanel:',1)[1].split('struct MembershipComparisonPanel:',1)[0]
        self.assertEqual(section.count(DESTINATION), 1)
        self.assertIn('Link(destination: guide)', section)
        manual = section[section.find('DisclosureGroup(isExpanded: $showExpiryAddress)'):]
        self.assertIn('DisclosureGroup(isExpanded: $showExpiryAddress)', manual)
        self.assertIn('Text(verbatim: guide.absoluteString)', manual)
        self.assertIn('.textSelection(.enabled)', manual)
        self.assertIn('[[UTType.plainText.identifier: guide.absoluteString]]', manual)
        self.assertIn('options: [.localOnly: true]', manual)
        self.assertIn('if !expanded { requestedExpiryCopy = false }', manual)
        self.assertNotRegex(manual, r'URLSession|openURL|model\.|Task\s*\{|UIPasteboard\.general\.(string|items)')

if __name__ == '__main__':
    unittest.main(verbosity=2)

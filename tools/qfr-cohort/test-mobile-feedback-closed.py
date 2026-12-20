"""Check native support-entry wording while the official public form is closed."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_session_unavailable.dart').read_text()
ACCOUNT = (ROOT / 'AppleApp/Sources/AccountScreens.swift').read_text()
PANEL = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileFeedback(unittest.TestCase):
    def test_android_labels_the_browser_handoff_as_read_only_help(self):
        self.assertTrue('只打开说明，不会提交问题或发送日志。' in ANDROID)
        self.assertIn("child: const Text('查看官方反馈说明')",ANDROID)
        self.assertIn('官网反馈表单暂未开放',ANDROID)

    def test_native_help_guides_local_preparation_without_sharing_device_details(self):
        for source in [ANDROID, ACCOUNT, PANEL]:
            self.assertIn('只记版本、时间和复现步骤', source)
            self.assertIn('遮住账号、设备编号和远程画面', source)

    def test_apple_keeps_the_help_destination_separate_from_sending(self):
        self.assertTrue('destination == .feedback ? "只打开说明，不会提交反馈。" : ""' in ACCOUNT)
        self.assertIn('只打开说明，不会提交反馈或发送日志。',PANEL)
        self.assertIn('Link(destination: feedbackHelp)',PANEL)

    def test_apple_offer_two_distinct_manual_feedback_addresses(self):
        service = (ROOT / 'AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').read_text()
        self.assertIn('target.fragment = "contact"', service)
        self.assertIn('https://qfremote.top/help/#feedback-privacy-checklist', service)
        account = ACCOUNT.split('private var manualAccountHelp: some View', 1)[1].split('private struct OfficialSafari', 1)[0]
        remote = PANEL.split('private func officialHelp(', 1)[1].split('private func manualHelpAddress(', 1)[0]
        self.assertIn('AccountWebDestination.feedbackChecklistURL', account)
        self.assertIn('manualAccountHelpRow(title: "反馈前脱敏清单", url: checklist)', account)
        self.assertIn('if copiedAccountHelp == url', account)
        self.assertIn('AccountWebDestination.feedbackChecklistURL', remote)
        self.assertIn('manualHelpAddress(checklist, copyTitle: "复制脱敏清单地址"', remote)
        self.assertNotIn('Link(destination: checklist)', remote)
        self.assertNotRegex(account, r'openURL\(|OfficialSafari|URLSession')


if __name__ == '__main__':
    unittest.main(verbosity=2)

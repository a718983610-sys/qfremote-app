"""Check native support-entry wording while the official public form is closed."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_session_unavailable.dart').read_text()
ACCOUNT = (ROOT / 'AppleApp/Sources/AccountScreens.swift').read_text()
PANEL = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class MobileFeedback(unittest.TestCase):
    def test_native_help_does_not_offer_the_forum_as_a_private_feedback_channel(self):
        windows = (ROOT / 'windows/product-desktop.html').read_text()
        note = windows.split('id="official-feedback-note"', 1)[1].split('</p>', 1)[0]
        for name, content in [('Android', ANDROID), ('Apple 远程页', PANEL), ('Apple 账号页', ACCOUNT), ('Windows', note)]:
            with self.subTest(platform=name):
                self.assertTrue('公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。' in content)

    def test_android_labels_the_browser_handoff_as_read_only_help(self):
        self.assertTrue('只打开说明，不会提交问题或发送日志。' in ANDROID)
        self.assertIn("child: const Text('查看官方反馈说明')",ANDROID)
        self.assertIn('官网反馈表单暂未开放',ANDROID)

    def test_native_help_guides_local_preparation_without_sharing_device_details(self):
        for source in [ANDROID, ACCOUNT, PANEL]:
            self.assertIn('只记版本、时间和复现步骤', source)
            self.assertIn('遮住账号、设备编号和远程画面', source)
            self.assertIn('另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。', source)
            self.assertIn('无法确认截图已脱敏时，改用文字描述，不附图。', source)

    def test_android_feedback_explains_where_to_find_only_the_local_version(self):
        notes = ANDROID.split("'帮助与反馈'", 1)[1].split("_openingHelp ? null : _openHelp", 1)[0]
        self.assertIn('点“跳到本机版本按钮”后，再点“查看本机安装版本”', notes)
        self.assertIn('onPressed: _focusInstalledVersion', notes)
        self.assertIn("child: const Text('跳到本机版本按钮')", notes)
        self.assertIn('minimumSize: const Size(48, 48)', notes)
        self.assertNotRegex(notes, r'Clipboard|invokeMethod|onPressed:\s*_readInstalledVersion')
        self.assertIn('只复制版本和构建号', notes)
        self.assertIn('不要用官网发布版本替代', notes)
        self.assertRegex(ANDROID, r": '查看本机安装版本',\s*textAlign: TextAlign.center")
        self.assertIn('onPressed: _readingInstalledVersion', ANDROID)

    def test_official_checklist_explains_android_shortcut_without_claiming_release(self):
        website = (ROOT / 'website/official/help/index.html').read_text()
        version_sources = website.split('<dl id="feedback-version-sources">', 1)[1].split('</dl>', 1)[0]
        row = version_sources.split('<dt>Android</dt><dd>', 1)[1].split('</dd>', 1)[0]
        self.assertIn('3.0 预览', row)
        self.assertIn('跳到本机版本按钮', row)
        self.assertIn('再点「查看本机安装版本」', row)
        self.assertIn('未读取', row)
        self.assertIn("child: const Text('跳到本机版本按钮')", ANDROID)

    def test_iphone_and_ipad_feedback_name_the_real_settings_path(self):
        navigation = (ROOT / 'AppleApp/Sources/RootNavigation.swift').read_text()
        self.assertIn('case .settings: return "设置"', navigation)
        self.assertIn('if section == .settings { LocalClientVersionPanel() }', navigation)
        self.assertIn('Text("本机应用版本")', ACCOUNT)
        self.assertIn('"查看本机安装版本"', ACCOUNT)
        manual = ACCOUNT.split('private var manualAccountHelp: some View', 1)[1].split('private struct OfficialSafari', 1)[0]
        remote = PANEL.split('private func officialHelp(', 1)[1].split('private func manualHelpAddress(', 1)[0]
        primary = ACCOUNT.split('struct AccountPanel: View', 1)[1].split('private var manualAccountHelp', 1)[0]
        self.assertIn('FeedbackLocalVersionNote()', primary)
        self.assertNotIn('FeedbackLocalVersionNote()', manual)
        self.assertEqual(primary.count('FeedbackLocalVersionNote()'), 1)
        self.assertIn('FeedbackLocalVersionNote()', remote.split('if let checklist', 1)[0])
        self.assertEqual(remote.count('FeedbackLocalVersionNote()'), 1)
        note = ACCOUNT.split('struct FeedbackLocalVersionNote: View', 1)[1].split('struct LocalClientVersionPanel', 1)[0]
        for part in ('设置 → 本机应用版本 → 查看本机安装版本', '只复制版本和构建号', '不要用官网发布版本替代'):
            self.assertIn(part, note)
        self.assertNotRegex(note, r'Link\(|Button\(|Bundle\.|UIPasteboard|URLSession')

    def test_apple_keeps_the_help_destination_separate_from_sending(self):
        self.assertTrue('destination == .feedback ? "只打开说明，不会提交反馈。" : ""' in ACCOUNT)
        self.assertIn('只打开说明，不会提交反馈或发送日志。',PANEL)
        self.assertIn('Link(destination: feedbackHelp)',PANEL)

    def test_api_preview_help_is_not_an_activation_or_credential_action(self):
        url = 'https://qfremote.top/help/#api-manual-preview'
        self.assertIn(url, ANDROID)
        android = ANDROID.split("title: const Text('API 预览说明')", 1)[1].split('ExpansionTile(', 1)[0]
        self.assertIn('SelectableText(_officialApiPreviewAddress)', android)
        self.assertIn('不生成密钥', android)
        self.assertNotRegex(android, r'MethodChannel|Navigator|launchUrl')
        unconfigured = PANEL.split('if !model.configured {', 1)[1].split('if let help = AccountWebDestination.feedback.url', 1)[0]
        self.assertIn('apiPreviewHelp', unconfigured)
        apple = PANEL.split('private var apiPreviewHelp: some View', 1)[1].split('private func directoryRefreshButton(', 1)[0]
        self.assertIn(url, apple)
        self.assertIn('Link(destination: apiPreview)', apple)
        self.assertIn('manualHelpAddress(apiPreview', apple)
        self.assertIn('不生成密钥', apple)
        self.assertNotRegex(apple, r'model\.refreshDevices\(|model\.pick\(')

    def test_api_help_remains_available_in_apple_idle_directory(self):
        idle = PANEL.split('if !model.devices.isEmpty {', 1)[1].split('if scene == .active, let target', 1)[0]
        helper = PANEL.split('private var apiPreviewHelp: some View', 1)[1].split('private func directoryRefreshButton(', 1)[0]
        self.assertIn('if scene == .active { apiPreviewHelp }', idle)
        self.assertIn('不是下载按钮', helper)
        self.assertIn('不生成密钥', helper)
        self.assertNotRegex(helper, r'model\.refreshDevices\(|model\.pick\(')

    def test_permission_explanation_is_an_address_not_a_permission_action(self):
        url = 'https://qfremote.top/help/#stop-or-revoke'
        self.assertIn(url, ANDROID)
        android = ANDROID.split("title: const Text('停止查看与撤销授权')", 1)[1].split('ExpansionTile(', 1)[0]
        self.assertIn('SelectableText(_officialPermissionGuideAddress)', android)
        self.assertIn('不会修改设备权限', android)
        self.assertNotRegex(android, r'MethodChannel|Navigator|launchUrl')
        apple = PANEL.split('private func officialHelp(', 1)[1].split('private func manualHelpAddress(', 1)[0]
        self.assertIn(url, apple)
        self.assertIn('Link(destination: permissionGuide)', apple)
        self.assertIn('manualHelpAddress(permissionGuide', apple)
        self.assertIn('不会修改设备权限', apple)
        self.assertNotRegex(apple, r'model\.refreshDevices\(|model\.pick\(')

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

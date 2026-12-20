"""Public mobile version-help links, verified in source rather than on-device."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]

class MobileRemovalGuide(unittest.TestCase):
    def test_android_disclosure_stays_local_and_selectable(self):
        source = (ROOT/'android-app/lib/ui/product_session_unavailable.dart').read_text()
        self.assertIn('https://qfremote.top/download/#before-uninstall-android', source)
        guide = source.split('Widget _manualReleaseGuide(ThemeData theme)', 1)[1]
        self.assertIn('_officialAndroidReleaseAddress', guide)
        self.assertIn('手动查看 Android 版本、更新与卸载指引地址', guide)
        self.assertIn('收起 Android 版本、更新与卸载指引地址', guide)
        self.assertIn('不会卸载或清除数据', guide)
        self.assertIn("_publicCopyAction(_officialAndroidRemovalAddress, '复制 Android 卸载前指引地址')", guide)
        self.assertNotRegex(guide, r'Navigator|MethodChannel|launchUrl')

    def test_apple_version_card_has_a_separate_public_guide(self):
        source = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        panel = source.split('struct LocalClientVersionPanel: View', 1)[1].split('struct DeviceEntitlementPanel: View', 1)[0]
        self.assertEqual(panel.count('https://qfremote.top/download/#before-uninstall-apple'), 1)
        self.assertEqual(panel.count('https://qfremote.top/download/#apple'), 1)
        self.assertEqual(panel.count('https://qfremote.top/download/#upgrade-apple'), 1)
        self.assertIn('Link(destination: updateGuide)', panel)
        self.assertIn('不会安装、续签或更新', panel)
        guide = panel.split('if let removalGuide', 1)[1].split('DisclosureGroup', 1)[0]
        self.assertIn('Link(destination: removalGuide)', guide)
        self.assertIn('不会卸载或清除本机数据', guide)
        self.assertIn('minHeight: 44', guide)
        self.assertNotRegex(guide, r'Button\s*\{|UIPasteboard')
        fallback = panel.split('if let releasePage = releaseURL, let removalGuide = removalURL', 1)[1]
        fallback = fallback.split('DisclosureGroup', 1)[1].split('.onDisappear', 1)[0]
        self.assertIn('手动查看 Apple 版本、更新与卸载指引地址', fallback)
        for value in ('releasePage', 'removalGuide', 'updateGuide'):
            self.assertIn(f'Text({value}.absoluteString)', fallback)
        self.assertEqual(fallback.count('.textSelection(.enabled)'), 3)
        self.assertIn('minHeight: 44', fallback)
        self.assertNotRegex(fallback, r'Button\s*\{|UIPasteboard|Link\(|openURL|URLSession')
        site = (ROOT/'website/official/download/index.html').read_text()
        for client in ['windows','android','apple','web']:
            self.assertEqual(site.count(f'id="before-uninstall-{client}"'), 1)

if __name__ == '__main__':
    unittest.main(verbosity=2)

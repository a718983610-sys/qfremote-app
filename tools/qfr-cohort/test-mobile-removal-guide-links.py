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
        self.assertIn('不会卸载或清除数据', guide)
        self.assertIn("_publicCopyAction(_officialAndroidRemovalAddress, '复制 Android 卸载前指引地址')", guide)
        self.assertNotRegex(guide, r'Navigator|MethodChannel|launchUrl')

    def test_apple_version_card_has_a_separate_public_guide(self):
        source = (ROOT/'AppleApp/Sources/AccountScreens.swift').read_text()
        anchor = source.index('https://qfremote.top/download/#before-uninstall-apple')
        guide = source[anchor:].split(".onDisappear", 1)[0]
        self.assertIn('Link(destination: removalGuide)', guide)
        self.assertIn('不会卸载或清除本机数据', guide)
        self.assertIn('minHeight: 44', guide)
        self.assertNotRegex(guide, r'Button\s*\{|UIPasteboard')
        site = (ROOT/'website/official/download/index.html').read_text()
        for client in ['windows','android','apple','web']:
            self.assertEqual(site.count(f'id="before-uninstall-{client}"'), 1)

if __name__ == '__main__':
    unittest.main(verbosity=2)

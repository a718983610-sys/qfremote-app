"""Source coverage for local scroll-only return on native long directories."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
class DirectoryTop(unittest.TestCase):
    def test_android_long_list_uses_only_a_local_scroll_controller(self):
        s=(ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
        self.assertIn('controller: _directoryScroll',s)
        self.assertIn('_directoryScroll.dispose();',s)
        self.assertIn('_directoryScroll.jumpTo(_directoryScroll.position.minScrollExtent);',s)
        self.assertIn('_devices.length >= 8',s)
        self.assertIn('回到设备列表开头',s)

    def test_android_short_directory_can_return_after_a_timeout_or_interruption(self):
        s=(ROOT/'android-app/lib/ui/product_native_page.dart').read_text()
        area=s.split("else if (_directoryNotice case final notice? when _view",1)[1].split("if (_nextAfter != null)",1)[0]
        jump=area.split('const ProductDirectoryHelp(),',1)[1]
        self.assertIn('_devices.length >= 8 ||',jump)
        for condition in ('_view == null','_park == null','!_loadingPage',
                          '_directoryNotice == _directoryTimeoutNotice',
                          '_directoryNotice == _directoryInterruptedNotice'):
            self.assertIn(condition,jump)
        self.assertIn('_directoryScroll.jumpTo(_directoryScroll.position.minScrollExtent);',jump)
        self.assertIn('minimumSize: const Size(48, 48)',jump)
        self.assertNotRegex(jump,r'_logout\(|_nextPage\(|_begin\(|launchUrl|Navigator')

    def test_apple_uses_the_current_scroll_view_and_no_gateway_for_the_jump(self):
        root=(ROOT/'AppleApp/Sources/RootNavigation.swift').read_text()
        s=(ROOT/'AppleApp/Sources/RemotePanel.swift').read_text()
        self.assertIn('ScrollViewReader { proxy in',root)
        self.assertIn('proxy.scrollTo(NativeDirectoryTopAnchor.header, anchor: .top)',root)
        self.assertIn('.id(NativeDirectoryTopAnchor.header)',s)
        self.assertIn('Button { scrollToDirectoryTop() }',s)
        self.assertIn('回到设备列表开头',s)

if __name__ == '__main__':
    unittest.main(verbosity=2)

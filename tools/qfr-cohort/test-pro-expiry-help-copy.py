"""Verify product copy only: no billing, activation, or device calls."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'server/webapp'
ASSETS = json.loads((WEB / 'ASSETS.json').read_text())
WEB_JS = (WEB / ASSETS['files']['app.js']).read_text()

class ProExpiryHelp(unittest.TestCase):
    def check_copy(self, text):
        self.assertIn('普通会员仍在有效期内', text)
        self.assertRegex(text, r'超额设备.*暂停.*不删除')
        self.assertIn('恢复后也要重新核对设备', text)

    def test_product_copy_keeps_resume_conditional(self):
        self.check_copy(WEB_JS.split('Views.purchase =',1)[1].split('const list =',1)[0])
        for path in [
            'windows/product-desktop.html',
            'android-app/lib/ui/me_page.dart',
            'android-app/lib/ui/product_session_unavailable.dart',
            'AppleApp/Sources/AccountScreens.swift',
            'website/official/pricing/index.html',
        ]:
            with self.subTest(path=path):
                self.check_copy((ROOT/path).read_text())

if __name__=='__main__':
    unittest.main(verbosity=2)

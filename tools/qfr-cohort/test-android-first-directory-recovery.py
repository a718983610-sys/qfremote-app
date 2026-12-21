"""Check first-directory recovery copy and authority order at source level."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
SIGN_IN = UI.split('Future<void> _signIn() async {', 1)[1].split('void _checkPage(', 1)[0]


class FirstDirectoryRecovery(unittest.TestCase):
    def test_directory_failure_has_separate_actionable_copy(self):
        self.assertIn('final query = _binding.challenge();', SIGN_IN)
        self.assertIn('checkingFirstDirectory = true;', SIGN_IN)
        branches = ['首次设备核对超时', '首次设备核对未能连接网络', '登录未完成']
        for message in branches:
            self.assertIn(message, SIGN_IN)
        self.assertRegex(SIGN_IN, r'_ when checkingFirstDirectory\s*=>\s*\'首次设备列表未能确认。未显示设备，请点“重新登录以查看设备”重试。')
        self.assertNotIn('error.toString()', SIGN_IN)

    def test_timeout_and_network_failure_name_the_actual_button_without_claiming_auth_failed(self):
        for title in ['首次设备核对超时', '首次设备核对未能连接网络']:
            line = next(line for line in SIGN_IN.splitlines() if title in line)
            self.assertIn('未显示设备', line)
            self.assertIn('重新登录以查看设备', line)

    def test_only_a_first_directory_failure_clarifies_why_devices_are_hidden(self):
        self.assertIn('登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。', UI)
        self.assertIn("_status = checkingFirstDirectory ? '$failure $_unconfirmedDirectoryNote' : failure;", SIGN_IN)

    def test_keeps_directory_validation_before_display_and_safe_fresh_retry(self):
        self.assertLess(SIGN_IN.index('_checkPage(directory, query, receipt);'), SIGN_IN.index('_login = receipt;'))
        self.assertLess(SIGN_IN.index('_login = receipt;'), SIGN_IN.index('_devices ='))
        self.assertLess(SIGN_IN.index('_retire(receipt);'), SIGN_IN.index('final failure = switch'))
        self.assertIn('onPressed: _auth || !_front ? null : _signIn', UI)
        self.assertIn("if (login != null && _front && _binding.sameLiveLogin(login)) ...[", UI)


if __name__ == '__main__':
    unittest.main(verbosity=2)

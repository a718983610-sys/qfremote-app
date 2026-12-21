"""Source contract for Android verified-empty guide; not Flutter execution."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_native_page.dart").read_text()
HELP = (ROOT / "website/official/help/index.html").read_text()
body = UI.split("if (login != null && _front && _binding.sameLiveLogin(login)) ...[", 1)[1]
empty = body.split("if (_devices.isEmpty)", 1)[1].split("if (_devices.isNotEmpty", 1)[0]


class AndroidFirstDeviceGuide(unittest.TestCase):
    def test_verified_empty_has_a_selectable_official_guide_not_an_enrollment_action(self):
        self.assertIn("https://qfremote.top/help/#qfcore-guide", UI)
        self.assertIn('id="qfcore-guide"', HELP)
        self.assertIn("SelectableText(", empty)
        self.assertIn("_firstDeviceGuideAddress", empty)
        self.assertIn("官方接入指南", empty)
        self.assertIn("3.0 自助登记暂未开放", empty)
        self.assertIn("长按复制", empty)
        self.assertNotRegex(empty, r"support\.openFeedback|MethodChannel|Clipboard\.setData|_begin\(")

    def test_verified_empty_can_recheck_without_relogin_or_controlling_a_device(self):
        self.assertIn("重新核对设备", empty)
        self.assertIn("_recheckEmptyDirectory", empty)
        recheck = UI.split("Future<void> _recheckEmptyDirectory()", 1)[1].split("bool _mayView", 1)[0]
        self.assertIn("_binding.sameLiveLogin(login)", recheck)
        self.assertIn("identical(_login, login)", recheck)
        self.assertIn("_pageEpoch == pageEpoch", recheck)
        self.assertIn("_port.directory(challenge, login)", recheck)
        self.assertLess(recheck.index("_checkPage(directory, challenge, login)"),
                        recheck.index("_devices ="))
        self.assertNotRegex(recheck, r"_signIn\(|freshLogin|_begin\(")

    def test_manual_stop_only_retires_this_empty_directory_wait(self):
        self.assertIn("停止等待设备重查", empty)
        self.assertIn("onPressed: _stopWaitingForEmptyRecheck", empty)
        stop = UI.split("void _stopWaitingForEmptyRecheck()", 1)[1].split(
            "Future<void> _recheckEmptyDirectory()", 1)[0]
        for text in ("if (!_front || !_checkingEmptyDirectory) return;",
                     "_pageEpoch++;", "_checkingEmptyDirectory = false;",
                     "不会自动连接"):
            self.assertIn(text, stop)
        self.assertNotRegex(stop, r"_logout\(|_port\.|_begin\(|_recheckEmptyDirectory\(")

    def test_guide_precedes_the_optional_sign_out_and_other_states_do_not_offer_it(self):
        self.assertIn("退出并返回登录", empty)
        self.assertIn("SelectableText(", empty)
        self.assertLess(empty.index("SelectableText("), empty.index("退出并返回登录"))
        self.assertIn("只看说明不必退出", empty)
        self.assertIn("退出不会自动登录、绑定设备或开启远程连接", empty)
        self.assertIn("重新登录以查看设备", empty)
        self.assertEqual(empty.count("onPressed: _logout"), 1)
        self.assertNotRegex(empty, r"onPressed:\s*_signIn|_port\.directory")
        other = body.split("if (_devices.isNotEmpty", 1)[1]
        self.assertNotIn("_firstDeviceGuideAddress", other)
        profile = (ROOT / "tools/qfr-cohort/android-product/files.txt").read_text().splitlines()
        self.assertIn("lib/ui/product_native_page.dart", profile)


if __name__ == "__main__":
    unittest.main(verbosity=2)

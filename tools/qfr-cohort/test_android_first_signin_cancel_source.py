"""Source guard for local cancellation; does not execute Flutter or prove host revocation."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT/"android-app/lib/ui/product_native_page.dart").read_text()
TEST = (ROOT/"android-app/test/product_directory_timeout_test.dart").read_text()


class AndroidFirstSignInCancel(unittest.TestCase):
    def test_pending_sign_in_has_a_wrapping_touch_action(self):
        self.assertIn("onPressed: _stopWaitingForSignIn", UI)
        area = UI.split("if (_auth && _front)", 1)[1].split("if (_status case", 1)[0]
        self.assertIn("minimumSize: const Size(48, 48)",area)
        self.assertIn("textAlign: TextAlign.center",area)
        self.assertIn("停止等待登录核对",area)
        self.assertIn("停止等待首次设备核对",area)

    def test_cancel_retires_pending_attempt_and_has_no_auto_retry(self):
        action = UI.split("void _stopWaitingForSignIn()",1)[1].split("Future<void> _signIn()",1)[0]
        self.assertIn("if (!_live || !_front || !_auth || _login != null) return;",action)
        self.assertIn("_logout(",action)
        self.assertIn("notice: checkingDirectory",action)
        self.assertNotIn("_signIn(",action)
        logout = UI.split("void _logout(",1)[1].split("@override",1)[0]
        self.assertIn("_authEpoch++;",logout)
        self.assertIn("if (pending != null) _retire(pending);",logout)
        sign_in = UI.split("Future<void> _signIn()",1)[1].split("void _checkPage",1)[0]
        self.assertIn("if (!_currentAuth(epoch)) _retire(login);",sign_in)
        self.assertLess(sign_in.index("if (!_currentAuth(epoch)) return;", sign_in.index(".directory(query, receipt)")),
                        sign_in.index("_devices = List.unmodifiable(directory.devices);"))
        self.assertIn("manual cancellation ignores old completion in both sign-in stages",TEST)


    def test_help_survives_stopping_or_backgrounding_the_first_directory_only(self):
        cancel = UI.split("void _stopWaitingForSignIn()",1)[1].split("Future<void> _signIn()",1)[0]
        lifecycle = UI.split("void didChangeAppLifecycleState(",1)[1].split("void dispose()",1)[0]
        logout = UI.split("void _logout(",1)[1].split("@override",1)[0]
        for path in (cancel, lifecycle):
            self.assertIn("final checkingDirectory = _pendingLogin != null;", path)
            self.assertIn("firstDirectoryUnconfirmed: checkingDirectory", path)
        self.assertIn("bool firstDirectoryUnconfirmed = false", logout)
        self.assertIn("_firstDirectoryUnconfirmed = firstDirectoryUnconfirmed;", logout)
        self.assertIn("if (_front && !_auth && _firstDirectoryUnconfirmed)", UI)
        self.assertIn("find.byType(ProductDirectoryHelp)", TEST)


    def test_only_unconfirmed_first_directory_banner_survives_repeat_background(self):
        lifecycle = UI.split("void didChangeAppLifecycleState(",1)[1].split("void dispose()",1)[0]
        self.assertIn("else if (!_firstDirectoryUnconfirmed)", lifecycle)
        self.assertIn("_status = null;", lifecycle.split("else if (!_firstDirectoryUnconfirmed)",1)[1])
        self.assertIn("backgroundTwiceKeepsFirstDirectoryNotice", TEST)
        self.assertIn("port.logins, 1", TEST.split("backgroundTwiceKeepsFirstDirectoryNotice",1)[1])


if __name__ == "__main__":
    unittest.main(verbosity=2)

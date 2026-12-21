"""Source routing checks; not a Flutter or live authorization test."""
from pathlib import Path
import unittest

SOURCE = (Path(__file__).resolve().parents[2] / 'android-app/lib/ui/product_native_page.dart').read_text()


class ExpiredDirectoryRoute(unittest.TestCase):
    def test_expiry_returns_to_sign_in_with_a_cause(self):
        self.assertIn("if (identical(_login, receipt)) _expireDirectoryLogin();", SOURCE)
        self.assertIn("登录状态已失效", SOURCE)
        self.assertIn("void _expireDirectoryLogin() {", SOURCE)
        handler = SOURCE.split("void _expireDirectoryLogin() {", 1)[1].split("void _logout(", 1)[0]
        self.assertIn("_returnToSignInAfterDirectoryFailure(", handler)
        self.assertIn("重新登录以查看设备", handler)

    def test_resume_click_and_next_do_not_use_expired_directory(self):
        for beginning, end in (
            ("Future<void> _nextPage()", "final pageEpoch"),
            ("Future<void> _begin(", "final attempt"),
            ("_front = front;", "final last = _park;"),
        ):
            with self.subTest(beginning=beginning):
                check = SOURCE.split(beginning, 1)[1].split(end, 1)[0]
                self.assertIn("!_binding.sameLiveLogin(login)", check)
                self.assertIn("_expireDirectoryLogin();", check)


if __name__ == "__main__":
    unittest.main()

"""Source verification for Android pagination copy and layout, not widget execution."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_native_page.dart").read_text()


class AndroidDirectoryRetry(unittest.TestCase):
    def test_timeout_and_interruption_name_the_same_explicit_retry_action(self):
        self.assertIn("static const _directoryRetryLabel = '重试加载更多设备';", UI)
        for kind in ('Timeout', 'Interrupted'):
            notice = re.search(
                rf"static const _directory{kind}Notice\s*=\s*'([^']+)';", UI
            ).group(1)
            self.assertIn("已保留当前列表", notice)
            self.assertIn("“$_directoryRetryLabel”", notice)
            self.assertNotIn("仍可查看", notice)
        self.assertIn("正在加载更多设备。已保留当前列表，查看前仍需核对授权。", UI)

    def test_explicit_cancel_keeps_verified_rows_and_ignores_the_old_response(self):
        cancel = UI.split('void _stopWaitingForNextPage()', 1)[1].split('Future<void> _nextPage()', 1)[0]
        self.assertIn('if (!_loadingPage || !_front) return;', cancel)
        self.assertIn('_pageEpoch++;', cancel)
        self.assertIn('_loadingPage = false;', cancel)
        self.assertIn('_directoryNotice = _directoryCancelledNotice;', cancel)
        for forbidden in ('_logout(', '_devices =', '_nextAfter =', '_begin('):
            self.assertNotIn(forbidden, cancel)
        self.assertIn("child: const Text('停止等待下一页')", UI)
        self.assertIn('onPressed: _stopWaitingForNextPage', UI)
        self.assertIn('_directoryNotice == _directoryCancelledNotice', UI)

    def test_page_failure_returning_to_login_names_the_visible_action(self):
        self.assertIn("child: const Text('重新登录以查看设备')", UI)
        self.assertIn('加载更多设备时网络中断。请检查网络，再点“重新登录以查看设备”。', UI)
        self.assertEqual(UI.count('未能继续核对设备。请点“重新登录以查看设备”。'), 2)

    def test_failed_pagination_clears_only_the_local_directory_and_says_so(self):
        self.assertIn('登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。', UI)
        helper = UI.split('void _returnToSignInAfterDirectoryFailure(String message)', 1)[1].split('void _logout', 1)[0]
        self.assertIn("_logout(notice:", helper)
        page = UI.split("Future<void> _nextPage()", 1)[1].split("} finally", 1)[0]
        self.assertEqual(page.count("_returnToSignInAfterDirectoryFailure("), 2)
        self.assertNotIn("_logout(", page)

    def test_pagination_retry_keeps_wrapping_and_a_full_touch_target(self):
        pagination = UI.split("if (_nextAfter != null)", 1)[1].split("],", 1)[0]
        self.assertIn("SizedBox(", pagination)
        self.assertIn("width: double.infinity", pagination)
        self.assertIn("minimumSize: const Size(48, 48)", pagination)
        self.assertIn("visualDensity: VisualDensity.standard", pagination)
        self.assertIn("textAlign: TextAlign.center", pagination)
        self.assertIn("? _directoryRetryLabel", pagination)
        self.assertIn("onPressed: _loadingPage || _view != null ? null : _nextPage", pagination)


if __name__ == "__main__":
    unittest.main(verbosity=2)

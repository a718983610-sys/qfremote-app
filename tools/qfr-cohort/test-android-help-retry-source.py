"""Checks Android source/staging contracts. No Flutter runtime or APK claim."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()
OPEN = UI.split("Future<void> _openHelp()", 1)[1].split("Future<void> _readInstalledVersion()", 1)[0]
COPY = UI.split("Future<void> _copyHelpAddress()", 1)[1].split("Future<void> _openHelp()", 1)[0]


class AndroidHelpRetrySource(unittest.TestCase):
    def test_manual_action_available_while_system_browser_receipt_is_pending(self):
        self.assertIn("onPressed: _toggleManualHelp", UI)
        self.assertIn("'收起帮助地址' : '手动查看帮助地址'", UI)
        self.assertIn("if (_manualHelpVisible) ...[", UI)
        toggle = UI.split("void _toggleManualHelp()", 1)[1].split("Future<void> _copyHelpAddress()", 1)[0]
        self.assertIn("_manualHelpRevision++;", toggle)
        self.assertIn("if (!_manualHelpVisible &&", toggle)
        self.assertIn("_copyReceiptAddress == _officialHelpAddress", toggle)
        self.assertIn("_copyReceiptAddress = null;", toggle)
        self.assertIn("_copyHelpStatus = null;", toggle)
        self.assertNotRegex(toggle, r"_copyAttempt\s*=|Clipboard|MethodChannel")

    def test_browser_retry_does_not_erase_the_manual_path_or_copy_receipt(self):
        self.assertIn("if (!opened && _manualHelpRevision == disclosureRevision) _manualHelpVisible = true;", OPEN)
        self.assertNotIn("_manualHelpVisible = false", OPEN)
        self.assertNotRegex(OPEN, r"_copyAttempt\s*=|_copyHelpStatus\s*=")
        self.assertIn("if (!_manualHelpVisible || _copyAttempt != null) return;", COPY)
        self.assertIn("if (!mounted || _copyAttempt != attempt || _copyReceiptAddress != address) return;", COPY)
        self.assertIn("if (_openingHelp) return;", OPEN)
        self.assertIn("final disclosureRevision = _manualHelpRevision;", OPEN)

    def test_slow_browser_receipt_does_not_free_the_open_button(self):
        self.assertIn("Timer(_helpReceiptTimeout, ()", OPEN)
        warning, launch = OPEN.split(".invokeMethod<bool>('support.openFeedback')", 1)
        self.assertIn("_openTimedOut = true;", warning)
        self.assertIn("if (_manualHelpRevision == disclosureRevision) _manualHelpVisible = true;", warning)
        self.assertNotIn("_openingHelp = false", warning)
        self.assertNotIn(".timeout(", launch)
        self.assertIn("timer.cancel();", launch)
        self.assertIn("if (!timedOut)", launch)
        self.assertIn("_openWaitTimer?.cancel();", UI)

    def test_staged_path_still_uses_the_same_official_address(self):
        self.assertIn("https://qfremote.top/help/#contact", UI)
        paths = (ROOT / "tools/qfr-cohort/android-product/files.txt").read_text().splitlines()
        self.assertIn("lib/ui/product_session_unavailable.dart", paths)


if __name__ == "__main__":
    unittest.main(verbosity=2)

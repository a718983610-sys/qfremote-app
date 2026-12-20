"""Source contract only. Flutter widget and device tests are separate."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()


class AndroidVersionCopy(unittest.TestCase):
    def test_only_current_verified_metadata_can_be_copied(self):
        action = UI.split("Future<void> _copyLocalInstalledVersion(", 1)[1].split("Future<void> _copyLocalText(", 1)[0]
        self.assertIn("!widget.product || !_hasInstalledVersion || version != _installedVersionText", action)
        self.assertIn("_copyLocalText(version, isVersion: true)", action)
        self.assertIn("_versionCopyAction(version)", UI)
        self.assertIn("复制本机版本", UI)
        self.assertIn("SelectableText(version)", UI)
        self.assertNotRegex(action, r"MethodChannel|_official|Navigator|setData")

    def test_new_read_invalidates_old_copy_receipt_but_not_pending_write(self):
        read = UI.split("Future<void> _readInstalledVersion()", 1)[1].split("@override", 1)[0]
        self.assertIn("_copyReceiptAddress == _installedVersionText", read)
        self.assertIn("_copyReceiptAddress = null;", read)
        self.assertIn("_copyHelpStatus = null;", read)
        self.assertNotIn("_copyAttempt = null", read)
        copy = UI.split("Future<void> _copyLocalText(", 1)[1].split("@override", 1)[0]
        self.assertIn("await Clipboard.setData(ClipboardData(text: address));", copy)
        self.assertIn("if (!stalled && _copyReceiptAddress == address)", copy)
        self.assertIn("_copyAttempt = null;", copy)


if __name__ == "__main__":
    unittest.main(verbosity=2)

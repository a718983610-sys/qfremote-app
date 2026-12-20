"""Read-only source assertions. These are not Flutter or Android-device tests."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()

class AndroidPublicHelpCopy(unittest.TestCase):
    def test_other_manual_addresses_also_have_an_explicit_copy_action(self):
        for address, label in (
            ("_officialAccountRecoveryAddress", "复制账号恢复说明地址"),
            ("_officialEntitlementHelpAddress", "复制权益说明地址"),
            ("_officialAndroidReleaseAddress", "复制 Android 官网版本地址"),
        ):
            with self.subTest(address=address):
                self.assertIn(f"_publicCopyAction({address}, '{label}')", UI)

    def test_receipt_is_bound_to_the_explicit_static_address(self):
        self.assertIn("ClipboardData(text: address)", UI)
        self.assertIn("if (_copyReceiptAddress == address)", UI)
        self.assertIn("_copyReceiptAddress = address;", UI)
        self.assertIn("_copyAttempt != attempt || _copyReceiptAddress != address", UI)
        self.assertIn("onPressed: _copyAttempt == null ? () => _copyPublicAddress(address) : null", UI)

    def test_slow_receipt_does_not_release_the_underlying_write_or_claim_late_success(self):
        body = UI.split("Future<void> _copyLocalText", 1)[1].split("Future<void> _openHelp", 1)[0]
        self.assertIn("Timer(_helpReceiptTimeout, ()", body)
        wait, native = body.split("await Clipboard.setData", 1)
        self.assertNotIn("_copyAttempt = null", wait)
        self.assertNotIn(".timeout(", native)
        self.assertIn("timer.cancel();", native)
        self.assertIn("if (!stalled && _copyReceiptAddress == address) _copyHelpStatus = status;", native)
        self.assertNotIn("再次尝试复制", wait)

if __name__ == "__main__":
    unittest.main(verbosity=2)

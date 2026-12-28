"""Android help disclosure source contract, not Flutter execution."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()


class AndroidHelpTopicReceipt(unittest.TestCase):
    def test_account_topic_closes_only_its_own_receipt(self):
        for title, address in (
            ("账号恢复说明", "_officialAccountRecoveryAddress"),
            ("账户注销说明", "_officialClosureAddress"),
            ("权益与到期说明", "_officialEntitlementHelpAddress"),
        ):
            with self.subTest(title=title):
                block = UI.split(f"title: const Text('{title}'),", 1)[1].split("children:", 1)[0]
                self.assertIn("onExpansionChanged:", block)
                self.assertIn(f"_onHelpTopicExpanded(expanded, {address})", block)
        helper = UI.split("void _onHelpTopicExpanded", 1)[1].split("Widget _versionCopyAction", 1)[0]
        self.assertIn("if (expanded || _copyReceiptAddress != address) return;", helper)
        self.assertIn("_copyReceiptAddress = null;", helper)
        self.assertNotIn("_copyAttempt =", helper)

    def test_release_and_removal_topics_share_disclosure_but_not_other_receipts(self):
        guide = UI.split("Widget _manualReleaseGuide", 1)[1].split("final class ProductDirectoryHelp", 1)[0]
        self.assertIn("if (!_showReleaseGuide &&", guide)
        self.assertIn("_copyReceiptAddress == _officialAndroidReleaseAddress", guide)
        self.assertIn("_copyReceiptAddress == _officialAndroidRemovalAddress", guide)
        self.assertIn("_copyReceiptAddress = null;", guide)
        self.assertNotIn("_copyAttempt =", guide)


if __name__ == "__main__":
    unittest.main(verbosity=2)

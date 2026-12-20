"""Apple help UI source contract. Does not execute SwiftUI, VoiceOver or clipboard."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PANEL = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()
MODEL = (ROOT / "AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift").read_text()
NATIVE = PANEL.split("private struct NativeReadOnlyPanel: View", 1)[1]
EMPTY = NATIVE.split("if scene == .active, let hint = model.directoryFeedback.emptyNextStep {", 1)[1]
# Stop before the sibling refresh UI, whether inlined or shared by top/footer.
EMPTY = re.split(
    r"Button \{ model\.refreshDevices\(\) \}|"
    r"directoryRefreshButton\(title: model\.directoryFeedback\.refreshTitle\)",
    EMPTY, maxsplit=1,
)[0]


class FirstGuideFallback(unittest.TestCase):
    def test_verified_empty_uses_the_same_address_for_open_and_manual_copy(self):
        self.assertIn("guard self == .empty else { return nil }", MODEL)
        self.assertIn("https://qfremote.top/help/#qfcore-guide", MODEL)
        self.assertIn('id="qfcore-guide"', (ROOT / "website/official/help/index.html").read_text())
        self.assertIn("let guide = model.directoryFeedback.firstDeviceGuideURL", EMPTY)
        self.assertIn("Link(destination: guide)", EMPTY)
        self.assertIn('manualHelpAddress(guide, copyTitle: "复制接入指南地址")', EMPTY)
        self.assertNotIn("AccountWebDestination.feedback", EMPTY)
        self.assertNotRegex(EMPTY, r"UIPasteboard|openURL\(|model\.(pick|refreshDevices)\(")

    def test_both_help_entries_share_the_fallback_but_confirm_their_own_url(self):
        self.assertIn("private func manualHelpAddress", NATIVE)
        feedback = NATIVE.split("private func officialHelp(", 1)[1].split("private func manualHelpAddress", 1)[0]
        manual = NATIVE.split("private func manualHelpAddress", 1)[1].split("private func directoryActionLabel", 1)[0]
        self.assertIn('manualHelpAddress(feedbackHelp, copyTitle: "复制帮助地址")', feedback)
        self.assertIn("DisclosureGroup", manual)
        self.assertIn("Text(verbatim: url.absoluteString)", manual)
        self.assertIn(".textSelection(.enabled)", manual)
        self.assertIn('disclosureTitle: String = "浏览器打不开？"', manual)
        self.assertIn("directoryActionLabel(disclosureTitle)", manual)
        self.assertRegex(manual, r"Button\s*\{\s*UIPasteboard\.general\.setItems\(")
        self.assertIn("DisclosureGroup(isExpanded: expansion)", manual)
        self.assertIn("get: { expandedHelpAddresses.contains(url) }", manual)
        self.assertIn("expandedHelpAddresses.remove(url)", manual)
        self.assertIn("if copiedHelpAddress == url { copiedHelpAddress = nil }", manual)
        self.assertIn("if copiedHelpAddress == url", manual)
        self.assertIn(".onDisappear {", manual)
        self.assertIn("UIAccessibility.isVoiceOverRunning", manual)
        self.assertIn("UIAccessibility.post(notification: .announcement", manual)


if __name__ == "__main__":
    unittest.main(verbosity=2)

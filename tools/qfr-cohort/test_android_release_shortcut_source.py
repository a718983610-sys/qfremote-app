"""Check the first-screen release shortcut is local-only; no device involved."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_session_unavailable.dart").read_text()


class ReleaseShortcut(unittest.TestCase):
    def test_release_shortcut_is_on_the_product_first_screen(self):
        top = UI.split("Widget _body(BuildContext context)", 1)[1].split("'帮助与反馈'", 1)[0]
        self.assertIn("if (widget.product)", top)
        self.assertIn("onPressed: _showOfficialReleaseGuide", top)
        self.assertIn("跳到 Android 官网发布说明", top)
        self.assertIn("minimumSize: const Size(48, 48)", top)

    def test_release_shortcut_discloses_and_moves_focus_without_external_action(self):
        jump = UI.split("void _showOfficialReleaseGuide()", 1)[1].split("void _toggleReleaseGuide()", 1)[0]
        self.assertIn("if (!_showReleaseGuide) _toggleReleaseGuide()", jump)
        self.assertIn("addPostFrameCallback", jump)
        self.assertIn("if (!mounted || !_showReleaseGuide) return;", jump)
        self.assertIn("_focusVersionGuide(_releaseGuideFocus)", jump)
        self.assertNotRegex(jump, r"invokeMethod|Clipboard|Navigator|_openHelp")


if __name__ == "__main__":
    unittest.main()

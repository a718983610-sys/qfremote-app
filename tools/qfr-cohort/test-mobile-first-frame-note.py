"""Verify that mobile first-frame visibility and its hint use the existing view phase."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID = (ROOT / 'android-app/lib/ui/product_native_page.dart').read_text()
APPLE = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()


class FirstFrameNote(unittest.TestCase):
    def test_android_wait_note_is_derived_from_first_frame_and_is_static(self):
        self.assertTrue("if (waitingForFirstFrame)\n                const ExcludeSemantics(child: Text(_firstFrameWaitNote))" in ANDROID)
        self.assertIn("final waitingForFirstFrame = _view != null && _firstAt == null;", ANDROID)
        self.assertIn("画面尚未显示，可随时取消。", ANDROID)
        self.assertIn("hint: waitingForFirstFrame ? _firstFrameWaitNote : null", ANDROID)

    def test_apple_wait_note_does_not_reuse_directory_loading_state(self):
        self.assertTrue('if model.waitingToShowView {\n                        Text(Self.firstFrameWaitNote)' in APPLE)
        self.assertIn('var waitingToShowView: Bool { busy && directoryFeedback != .checking }', APPLE)
        self.assertIn('画面尚未显示，可随时取消。', APPLE)
        self.assertIn('.accessibilityHint(model.waitingToShowView ? Text(verbatim: Self.firstFrameWaitNote) : Text(""))', APPLE)


if __name__ == '__main__':
    unittest.main(verbosity=2)

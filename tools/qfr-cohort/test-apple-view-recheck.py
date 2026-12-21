"""Apple source route assertions; does not run SwiftUI or open a device."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PANEL = (ROOT / 'AppleApp/Sources/RemotePanel.swift').read_text()
STATE = (ROOT / 'AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift').read_text()


class AppleViewRecheck(unittest.TestCase):
    def test_failed_view_offers_named_directory_only_control(self):
        self.assertTrue('public static let viewRetryTitle = "重新核对设备列表"' in STATE)
        self.assertTrue('if model.viewRetrySuggested {' in PANEL)
        self.assertIn('directoryRefreshButton(title: ProductDirectoryFeedback.viewRetryTitle)', PANEL)
        self.assertIn('Button { model.refreshDevices() }', PANEL)
        self.assertIn('只核对设备列表，不会自动重开画面。', PANEL)
        self.assertIn('再选择设备', STATE)

    def test_only_started_frame_stream_uses_first_frame_deadline_copy(self):
        receive = PANEL.split('private func receive(', 1)[1].split('func canPresent(', 1)[0]
        self.assertIn('operation:operation, waitingForFirstFrame: true', receive)
        deadline = PANEL.split('private func armDeadline(', 1)[1].split('private func failMessage(', 1)[0]
        self.assertIn('waitingForFirstFrame: Bool = false', deadline)
        self.assertIn('firstFrameTimedOut: waitingForFirstFrame', deadline)
        self.assertLess(deadline.index('self.killOperations()'), deadline.index('self.failMessage(operation'))
        fail = PANEL.split('private func failMessage(', 1)[1].split('private func killOperations()', 1)[0]
        self.assertIn('if firstFrameTimedOut', fail)
        self.assertIn('ProductDirectoryFeedback.firstFrameTimeoutMessage', fail)
        self.assertIn('等待首帧超时，未显示画面。', STATE)
        self.assertIn('再手动选择设备。不会自动重开画面。', STATE)

    def test_failure_and_dismissal_control_the_offer(self):
        self.assertTrue('@Published private(set) var viewRetrySuggested = false' in PANEL)
        fail = PANEL.split('private func failMessage(', 1)[1].split('private func killOperations()',1)[0]
        self.assertIn('viewRetrySuggested = operation != .directory', fail)
        reset = PANEL.split('private func killOperations()',1)[1].split('private func dropControl()',1)[0]
        self.assertIn('viewRetrySuggested = false', reset)
        opening = PANEL.split('private func open(_ scope:',1)[1].split('private func receive(',1)[0]
        self.assertIn('viewRetrySuggested = false', opening)


if __name__ == '__main__':
    unittest.main(verbosity=2)

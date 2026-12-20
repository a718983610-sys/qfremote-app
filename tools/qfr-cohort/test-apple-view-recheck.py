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

"""Verify source wiring for the Apple directory retry; not a VoiceOver runtime test."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATE = (ROOT / "AppleApp/Services/Sources/AppleClientServices/ProductDirectoryFeedback.swift").read_text()
PANEL = (ROOT / "AppleApp/Sources/RemotePanel.swift").read_text()


class AppleDirectoryRetry(unittest.TestCase):
    def test_unconfirmed_clearly_differs_from_empty(self):
        self.assertTrue('设备列表未确认，未显示设备，也没有建立连接。' in STATE)
        self.assertTrue('核对设备超时，未显示设备列表。' in STATE)
        self.assertIn('guard self == .empty else { return nil }', STATE)

    def test_hidden_directory_is_not_conflated_with_removal(self):
        self.assertIn('这不代表设备已被删除或解绑。', STATE)
        message = STATE.split('public var message: String', 1)[1].split('public var offersOfficialFailureHelp', 1)[0]
        cases = dict(line.strip().split(': return ', 1) for line in message.splitlines() if ': return ' in line)
        for state in ('.unavailable', '.timedOut', '.networkInterrupted', '.interrupted'):
            self.assertIn('+ Self.hiddenDirectoryNote', cases['case ' + state])
        for state in ('.checking', '.empty', '.available(let count)', '.cancelled'):
            self.assertNotIn('hiddenDirectoryNote', cases['case ' + state])

    def test_interrupted_directory_names_manual_action_without_promising_reconnect(self):
        msg = STATE.split('public var message: String', 1)[1].split('public var offersOfficialFailureHelp', 1)[0]
        line = next(line for line in msg.splitlines() if 'case .interrupted:' in line)
        self.assertIn('设备核对已中断', line)
        self.assertIn('请点“', line)
        self.assertIn('refreshTitle', line)
        self.assertIn('不会自动连接', line)

    def test_explicit_voiceover_cancel_returns_to_the_directory_only_action(self):
        checking = PANEL.split('if model.directoryFeedback == .checking {', 1)[1].split('} else if model.busy', 1)[0]
        self.assertIn('scene == .active && directoryCancelFocused', checking)
        self.assertIn('.accessibilityFocused($directoryCancelFocused)', checking)
        self.assertIn('model.cancelDirectoryRefresh()', checking)
        retry = PANEL.split('directoryRefreshButton(title: model.directoryFeedback.refreshTitle)', 1)[1].split('if scene == .active,', 1)[0]
        self.assertIn('.accessibilityFocused($directoryRetryFocused)', retry)
        self.assertIn('model.directoryFeedback == .cancelled', retry)
        self.assertIn('directoryRetryFocused = true', retry)
        self.assertIn('已取消。只重新核对列表，不会开启远程查看。', STATE)

    def test_only_directory_recovery_states_have_retry_specific_hint(self):
        self.assertTrue('public var retryAccessibilityHint: String?' in STATE)
        hint = STATE.split('public var retryAccessibilityHint: String?',1)[1].split('public var refreshTitle',1)[0]
        for state in ['.unavailable', '.timedOut', '.networkInterrupted', '.cancelled', '.interrupted']:
            self.assertIn('case '+state+':', hint)
        self.assertIn('case .needsRefresh, .checking, .empty, .available: return nil', hint)
        network_hint = next(line for line in hint.splitlines() if 'case .networkInterrupted:' in line)
        self.assertIn('只核对列表，不会开启查看', network_hint)
        self.assertIn('directoryRefreshButton(title: model.directoryFeedback.refreshTitle)\n                        .accessibilityHint(Text(verbatim: model.directoryFeedback.retryAccessibilityHint ?? ""))', PANEL)
        self.assertIn('Button { model.refreshDevices() }', PANEL)


if __name__ == '__main__':
    unittest.main(verbosity=2)

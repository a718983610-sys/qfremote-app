"""Source contract checks only; not a Swift build or a real provider test."""
from pathlib import Path
import unittest

SOURCE = (Path(__file__).resolve().parents[2] / "AppleApp/Sources/RemotePanel.swift").read_text()


def method(start, end):
    return SOURCE.split(start, 1)[1].split(end, 1)[0]


class StaleDirectoryPresentation(unittest.TestCase):
    def test_idle_return_checks_previously_displayed_directory(self):
        source = method("func enterForeground()", "func enterBackground()")
        self.assertIn("if lifecycle.phase == .idle && picture == nil && busy == false", source)
        self.assertIn("devices.contains(where: { gateway?.isCurrent($0.scope) != true })", source)
        self.assertIn("retireStaleDirectory()", source)

    def test_stale_tap_retires_rows_instead_of_silently_ignoring_tap(self):
        source = method("func pick(_ device:", "private func validate(")
        self.assertIn("guard foreground, !busy, devices.contains(device), lifecycle.phase == .idle", source)
        self.assertIn("guard gateway?.isCurrent(device.scope) == true", source)
        self.assertLess(source.index("retireStaleDirectory()"), source.index("open(device.scope"))
        helper = source.split("private func retireStaleDirectory()", 1)[1]
        self.assertIn("devices = []", helper)
        self.assertIn("directoryFeedback = .needsRefresh", helper)
        self.assertIn("不会自动连接", helper)
        self.assertNotIn("gateway?.", helper)
        self.assertNotIn("refreshDevices()", helper)


if __name__ == "__main__":
    unittest.main()

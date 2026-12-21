"""Source-only routing contract. No Flutter/native receipt is claimed."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
UI = (ROOT / "android-app/lib/ui/product_native_page.dart").read_text()


class GatewayCancel(unittest.TestCase):
    def test_pending_gateway_stop_is_local_and_invalidates_attempt(self):
        self.assertIn("onPressed: _stopWaitingForGateway", UI)
        self.assertIn("停止等待网关核对", UI)
        stop = UI.split("void _stopWaitingForGateway()", 1)[1].split("Future<void> _probe()", 1)[0]
        self.assertIn("if (!_front) return;", stop)
        self.assertIn("_retireGatewayProbe(", stop)
        retired = UI.split("void _retireGatewayProbe(", 1)[1].split("void _stopWaitingForGateway", 1)[0]
        self.assertIn("_probeEpoch++;", retired)
        self.assertIn("_checking = false;", retired)
        self.assertNotIn("_port.", retired)
        self.assertNotIn("_signIn", retired)

    def test_retired_gateway_cannot_update_outcome_or_overwrite_new_check(self):
        probe = UI.split("Future<void> _probe()", 1)[1].split("bool _currentAuth", 1)[0]
        self.assertIn("final epoch = ++_probeEpoch;", probe)
        self.assertIn("_probeEpoch == epoch", probe)
        self.assertEqual(probe.count("if (!currentProbe()) return;"), 2)
        self.assertIn("if (currentProbe())", probe.split("finally", 1)[1])
        lifecycle = UI.split("void didChangeAppLifecycleState", 1)[1].split("void dispose()", 1)[0]
        self.assertIn("_retireGatewayProbe(", lifecycle)


if __name__ == "__main__":
    unittest.main()

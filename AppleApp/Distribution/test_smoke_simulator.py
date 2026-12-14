"""Offline smoke-orchestrator contracts. No xcrun, physical device or real product."""
import base64
import contextlib
import io
import json
import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path

from smoke_simulator import COMPLETE, smoke

RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-18-5"
PHONE = "00000000-0000-4000-8000-000000000001"
PAD = "00000000-0000-4000-8000-000000000002"
FRESH = "00000000-0000-4000-8000-000000000003"
BUNDLE = "test.local.fixture"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


class SmokeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.app = Path(tmp.name) / "app fixture.app"
        self.app.mkdir()
        self.output = Path(tmp.name) / "sim"
        self.report = self.output / "simulator-launch.json"
        self.product("iPhoneSimulator")
        self.inventory = [dict(name=name, state="Shutdown", udid=uid, isAvailable=True,
                               deviceTypeIdentifier="com.apple.CoreSimulator.SimDeviceType." + name)
                          for name, uid in (("iPhone", PHONE), ("iPad", PAD))]
        self.calls = []
        self.errors = {}
        self.screenshot = PNG
        self.created = FRESH
        self.launch = f"{BUNDLE}: 123\n"

    def product(self, platform):
        (self.app / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": BUNDLE, "CFBundleSupportedPlatforms": [platform]}))

    def fake(self, stage, *args, seconds=150):
        self.calls.append((stage, *args))
        if stage == "list":
            return json.dumps({"devices": {RUNTIME: self.inventory}})
        if stage == "create":
            self.assertEqual(args[1:], (self.inventory[1]["deviceTypeIdentifier"], RUNTIME))
            return self.created + "\n"
        uid = args[1] if stage == "launch" else args[0]
        if (stage, uid) in self.errors:
            raise self.errors[stage, uid]
        if stage == "install":
            self.assertEqual(seconds, 150)
            self.assertEqual(args[1], str(self.app))
        if stage == "launch":
            self.assertEqual(args[-1], BUNDLE)
            return self.launch
        if stage == "io" and self.screenshot is not None:
            Path(args[-1]).write_bytes(self.screenshot)
        return ""

    def verify(self, exit_code):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(smoke(self.app, self.output, run=self.fake), exit_code)
        return json.loads(self.report.read_text())

    def test_serial_both_families_require_launch_and_png(self):
        report = self.verify(0)
        self.assertEqual([c[0] for c in self.calls],
                         ["list"] + ["boot", "bootstatus", "install", "launch", "io", "shutdown"] * 2)
        for model in ("iPhone", "iPad"):
            self.assertEqual(report[model]["status"], COMPLETE)
            self.assertEqual((self.output / report[model]["screenshot"]).read_bytes(), PNG)
            self.assertEqual(len(report[model]["attempts"]), 1)

    def test_ipad_install_timeout_retries_once_on_new_same_type_and_runtime(self):
        self.errors["install", PAD] = subprocess.TimeoutExpired("install", 150)
        report = self.verify(0)
        first, second = report["iPad"]["attempts"]
        self.assertTrue(report["iPad"]["recoveredAfterInstallTimeout"])
        self.assertEqual((first["status"], second["status"]), ("FAIL", COMPLETE))
        self.assertEqual(first["steps"][2]["status"], "TIMEOUT")
        self.assertEqual(first["steps"][2]["timeoutSeconds"], 150)
        self.assertIn("elapsedSeconds", first["steps"][2])
        self.assertEqual(second["device"], FRESH)
        self.assertEqual([c[1] for c in self.calls if c[0] == "install"], [PHONE, PAD, FRESH])
        self.assertEqual([c[1] for c in self.calls if c[0] == "delete"], [FRESH])
        self.assertEqual(self.calls[-2:], [("shutdown", FRESH), ("delete", FRESH)])

    def test_two_timeouts_stay_red(self):
        for uid in (PAD, FRESH):
            self.errors["install", uid] = subprocess.TimeoutExpired("install", 150)
        report = self.verify(1)
        self.assertEqual(report["iPad"]["status"], "FAIL")
        self.assertEqual(len(report["iPad"]["attempts"]), 2)
        self.assertFalse((self.output / "iPad-launch.png").exists())
        self.assertEqual(self.calls[-1], ("delete", FRESH))

    def test_real_install_error_not_retried_and_other_family_still_runs(self):
        self.errors["install", PHONE] = subprocess.CalledProcessError(1, "install", stderr="invalid app")
        report = self.verify(1)
        self.assertEqual(report["iPhone"]["attempts"][0]["steps"][2]["stderr"], "invalid app")
        self.assertEqual(report["iPad"]["status"], COMPLETE)
        self.assertNotIn("create", [c[0] for c in self.calls])

    def test_boot_timeout_cleanup_without_install(self):
        self.errors["boot", PAD] = subprocess.TimeoutExpired("boot", 150)
        self.verify(1)
        self.assertEqual(self.calls[-2:], [("boot", PAD), ("shutdown", PAD)])

    def test_invalid_launch_receipt(self):
        self.launch = "wrong.bundle: 0"
        self.verify(1)
        self.assertNotIn("io", [c[0] for c in self.calls])

    def test_launch_timeout_retries_on_fresh_same_type_and_runtime(self):
        self.errors["launch", PAD] = subprocess.TimeoutExpired("launch", 150)
        result = self.verify(0)["iPad"]
        first, second = result["attempts"]
        self.assertEqual((first["status"], second["status"]), ("FAIL", COMPLETE))
        self.assertEqual(first["steps"][3]["stage"], "launch")
        self.assertEqual(first["steps"][3]["status"], "TIMEOUT")
        self.assertTrue(result["recoveredAfterLaunchTimeout"])
        self.assertFalse(result["recoveredAfterInstallTimeout"])
        self.assertEqual(second["device"], FRESH)
        self.assertEqual([c[1] for c in self.calls if c[0] == "install"], [PHONE, PAD, FRESH])
        self.assertEqual([c[1] for c in self.calls if c[0] == "delete"], [FRESH])
        self.assertEqual(self.calls[-2:], [("shutdown", FRESH), ("delete", FRESH)])

    def test_two_launch_timeouts_stay_red(self):
        for uid in (PAD, FRESH):
            self.errors["launch", uid] = subprocess.TimeoutExpired("launch", 150)
        result = self.verify(1)["iPad"]
        self.assertEqual(result["status"], "FAIL")
        self.assertEqual(len(result["attempts"]), 2)
        self.assertFalse((self.output / "iPad-launch.png").exists())

    def test_launch_non_timeout_failure_not_retried(self):
        self.errors["launch", PAD] = subprocess.CalledProcessError(1, "launch", stderr="app failure")
        result = self.verify(1)["iPad"]
        self.assertEqual(len(result["attempts"]), 1)
        self.assertNotIn("create", [c[0] for c in self.calls])

    def test_launch_timeout_and_cleanup_failure_not_retried(self):
        self.errors["launch", PAD] = subprocess.TimeoutExpired("launch", 150)
        self.errors["shutdown", PAD] = subprocess.CalledProcessError(1, "shutdown")
        result = self.verify(1)["iPad"]
        self.assertEqual(len(result["attempts"]), 1)
        self.assertIn("cleanupError", result["attempts"][0])
        self.assertNotIn("create", [c[0] for c in self.calls])

    def test_missing_family_never_green(self):
        self.inventory[1]["isAvailable"] = False
        self.assertEqual(self.verify(1)["iPad"]["status"], "NOT_RUN")

    def test_live_simulator_never_modified(self):
        self.inventory[1]["state"] = "Booted"
        self.assertEqual(self.verify(0)["iPad"]["attempts"][0]["device"], FRESH)
        self.assertFalse(any(PAD in c for c in self.calls))

    def test_no_delete_when_create_returns_known_id(self):
        self.inventory[1]["state"] = "Booted"
        self.created = PAD
        self.assertEqual(self.verify(1)["iPad"]["status"], "FAIL")
        self.assertFalse(any(PAD in c for c in self.calls))

    def test_no_runtime_substitution_without_device_type(self):
        del self.inventory[1]["deviceTypeIdentifier"]
        self.errors["install", PAD] = subprocess.TimeoutExpired("install", 150)
        self.assertEqual(len(self.verify(1)["iPad"]["attempts"]), 1)

    def test_missing_screenshot_fails(self):
        self.screenshot = None
        self.verify(1)

    def test_truncated_screenshot_fails(self):
        self.screenshot = PNG[:22]
        self.verify(1)

    def test_cleanup_error_fails(self):
        self.errors["shutdown", PAD] = subprocess.CalledProcessError(1, "shutdown")
        self.assertIn("cleanupError", self.verify(1)["iPad"]["attempts"][0])

    def test_interruption_retains_first_receipt_and_active_step(self):
        self.errors["install", PAD] = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.verify(1)
        report = json.loads(self.report.read_text())
        self.assertEqual(report["iPhone"]["status"], COMPLETE)
        self.assertEqual(report["iPad"]["status"], "RUNNING")
        self.assertEqual(report["iPad"]["attempts"][0]["steps"][2]["stage"], "install")

    def test_reject_device_product_and_stale_output(self):
        self.product("iPhoneOS")
        with self.assertRaises(ValueError):
            self.verify(1)
        self.product("iPhoneSimulator")
        self.output.mkdir()
        (self.output / "iPhone-launch.png").write_bytes(PNG)
        with self.assertRaises(FileExistsError):
            self.verify(1)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)

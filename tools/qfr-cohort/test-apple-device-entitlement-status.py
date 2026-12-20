"""Source contract for Apple ordinary-device account states; no SwiftUI runtime."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ACCOUNT = (ROOT / "AppleApp/Sources/AccountScreens.swift").read_text()
PANEL = ACCOUNT.split("struct DeviceEntitlementPanel: View", 1)[1].split(
    "struct LifecyclePanel: View", 1
)[0]


class DeviceEntitlementStatus(unittest.TestCase):
    def test_loading_unconfirmed_and_verified_empty_use_separate_messages(self):
        self.assertRegex(PANEL, re.compile(
            r'if model\.busy \{\s*deviceListStatus\("正在核对设备清单"\)\s*\}'
            r' else if let account = model\.account,\s*'
            r'case \.authenticated = account\.session\.evaluated\(at: now\)'))
        self.assertIn('deviceListStatus("尚未核对设备清单")', PANEL)
        self.assertIn('deviceListStatus("已核对，暂无设备记录")', PANEL)
        self.assertIn("请在「登录」页核对账号后再回来。", PANEL)
        self.assertIn("当前版本无法核对账号，因此不会显示设备清单或名额。", PANEL)

    def test_empty_records_do_not_hide_verified_quota_or_imply_remote_access(self):
        self.assertIn("let devices = account.reconciledDevices(at: now).devices", PANEL)
        self.assertIn("account.quota(pool: .computer, at: now)", PANEL)
        self.assertIn("account.quota(pool: .mobile, at: now)", PANEL)
        self.assertRegex(PANEL, re.compile(
            r'if devices\.isEmpty \{\s*deviceListStatus\("已核对，暂无设备记录"\)'))
        self.assertIn("设备名单不代表可建立远程连接。", PANEL)
        self.assertIn(".accessibilityAddTraits(.isHeader)", PANEL)
        self.assertNotIn("UNLIMITED", PANEL)
        self.assertNotRegex(PANEL, r"\.refresh\(|\.canSelectRemoteTarget\(|\.pick\(")

if __name__ == "__main__":
    unittest.main(verbosity=2)

"""Offline Chromium through the actual admin actions; no services or accounts."""
import json
import os
from pathlib import Path
import subprocess
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
HTML = subprocess.check_output(
    ["node", "-e", "process.stdout.write(require('./server/ext/page').adminPageHtml())"],
    cwd=ROOT,
).decode("utf-8")
BASE = "http://qfr-ui-fixture.invalid"


class AdminDialog(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        path = os.environ.get("QFR_TEST_CHROMIUM")
        cls.browser = cls.pw.chromium.launch(executable_path=path, args=["--no-sandbox"])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 350, "height": 285}, reduced_motion="reduce")
        self.page = self.context.new_page()
        self.mutations = []
        self.unexpected = []
        self.preview_requests = 0
        self.page.route("**/*", self.route)
        self.page.goto(BASE + "/admin")
        expect(self.page.locator('[data-act="freeze"]')).to_be_visible()

    def tearDown(self):
        try:
            self.assertEqual(self.mutations, [], "no test may perform an admin write")
            self.assertEqual(self.unexpected, [], "fixture must not contact any external address")
        finally:
            self.context.close()

    def route(self, route):
        url = urlsplit(route.request.url)
        if f"{url.scheme}://{url.netloc}" != BASE:
            self.unexpected.append(route.request.url)
            return route.abort()
        if url.path == "/admin":
            return route.fulfill(content_type="text/html; charset=utf-8", body=HTML)
        elif url.path == "/admin/api/users":
            body = {"ok": True, "users": [{"login": "fixture-account", "exists": True, "liveKeyCount": 17}]}
        elif url.path == "/api/forum/sso-token" and route.request.method == "POST":
            # Unrelated eager initializer: return unavailable without creating even a fixture token.
            body = {"ok": False, "msg": "论坛登录不在测试范围"}
        elif url.path == "/admin/api/license/reclaim-preview" and route.request.method == "POST":
            self.preview_requests += 1
            body = {"ok": True, "keys": [
                {"reclaimable": True, "masked": f"FIXTURE-ONLY-{i:02}", "planName": "隔离预览套餐",
                 "source": "free", "statusText": "仅用于离线布局回归", "slots": {"pc": 1, "mobile": 2}}
                for i in range(17)
            ]}
        else:
            body = {"ok": False, "msg": "隔离回执"}
            if route.request.method != "GET":
                self.mutations.append(url.path)
        route.fulfill(content_type="application/json; charset=utf-8", body=json.dumps(body))

    def test_confirmation_is_named_and_escape_returns_focus_without_writing(self):
        trigger = self.page.locator('[data-act="freeze"]')
        trigger.click()
        dialog = self.page.get_by_role("dialog")
        expect(dialog).to_have_count(1, timeout=800)
        expect(self.page.locator("#m-cancel")).to_be_focused()
        for _ in range(6):
            self.page.keyboard.press("Tab")
            self.assertTrue(self.page.evaluate(
                "document.querySelector('#mask').contains(document.activeElement) || document.activeElement === document.body"))
        self.page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(trigger).to_be_focused()

    def test_validation_is_inline_and_clears_on_edit_or_reopen(self):
        trigger = self.page.locator('[data-act="rename"]')
        trigger.click()
        inp = self.page.locator("#m-input")
        expect(inp).to_be_focused()
        self.assertNotIn("danger", self.page.locator("#m-ok").get_attribute("class").split())
        self.page.locator("#m-ok").click()
        error = self.page.locator("#m-error")
        expect(error).to_have_text("请先填写新登录名。", timeout=800)
        expect(inp).to_have_attribute("aria-invalid", "true")
        expect(inp).to_be_focused()
        inp.fill("fixture-renamed")
        expect(error).to_be_hidden()
        self.page.keyboard.press("Escape")
        expect(trigger).to_be_focused()
        trigger.click()
        expect(inp).to_have_value("")
        expect(error).to_be_hidden()

    def test_long_preview_keeps_header_and_both_buttons_usable_at_200_percent(self):
        # A repeated preview may finish after the button click. Keep the local
        # fixture response async so this exercises reopening, not stale DOM text.
        self.page.evaluate("""() => {
            const send = window.fetch.bind(window);
            window.fetch = (path, options) => send(path, options).then(response =>
                path === "/admin/api/license/reclaim-preview" ?
                    new Promise(resolve => setTimeout(() => resolve(response), 180)) : response);
        }""")
        for index, (width, height, text_px) in enumerate([
            (320, 250, 32), (350, 285, 32), (844, 350, 32), (1024, 780, 16),
        ], 1):
            with self.subTest(width=width, height=height, text_px=text_px):
                self.page.set_viewport_size({"width": width, "height": height})
                self.page.add_style_tag(content=f"html {{ font-size: {text_px}px; }}")
                trigger = self.page.locator('[data-act="reclaim"]')
                trigger.click()
                # Equal text can still belong to the just-closed dialog. Wait
                # for this async preview to open a new visible native dialog.
                expect(self.page.get_by_role("dialog", name="收回密钥")).to_be_visible()
                expect(self.page.locator("#m-title")).to_have_text("收回密钥")
                expect(self.page.locator("#m-text")).to_contain_text("FIXTURE-ONLY-16")
                self.assertEqual(self.preview_requests, index)
                self.assertIn("danger", self.page.locator("#m-ok").get_attribute("class").split())
                for target in ("#m-title", "#m-cancel", "#m-ok"):
                    control = self.page.locator(target)
                    expect(control).to_be_visible()
                    b = control.bounding_box()
                    self.assertIsNotNone(b, target)
                    self.assertTrue(0 <= b["x"] and b["x"] + b["width"] <= width, (target, b))
                    self.assertTrue(0 <= b["y"] and b["y"] + b["height"] <= height, (target, b))
                scroller = self.page.locator(".modal-body")
                self.assertTrue(scroller.evaluate("el => el.scrollHeight > el.clientHeight"))
                scroller.evaluate("el => { el.scrollTop = el.scrollHeight; }")
                self.assertGreater(scroller.evaluate("el => el.scrollTop"), 0)
                expect(self.page.locator("#m-cancel")).to_be_in_viewport()
                self.page.locator("#m-cancel").click()
                expect(trigger).to_be_focused()


if __name__ == "__main__":
    unittest.main(verbosity=2)

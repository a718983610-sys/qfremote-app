"""Render /license/status in offline Chromium; only synthetic status responses."""
import os
from pathlib import Path
import subprocess
import unittest

from playwright.sync_api import sync_playwright

BASE = 'https://account-status.invalid'
HTML = subprocess.check_output(
    ['node', '-e', "process.stdout.write(require('./license-pages').statusPageHtml())"],
    cwd=Path(__file__).resolve().parent,
).decode('utf-8')


def reply(status, note='', *, active=None, history=False):
    return {'ok': True, 'view': {
        'displayStatus': status, 'statusNote': note, 'activeBan': active,
        'everBanned': history, 'hasKey': history, 'maskedKey': '••••' if history else '—',
        'planName': 'QFRemote 7日套餐' if history else 'QFRemote 试用套餐',
        'slots': {'pc': 1, 'pcMax': 2, 'mobile': 2, 'mobileMax': 2},
    }}


class AccountStatus(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv('QFR_TEST_CHROMIUM'),
                                             args=['--no-sandbox'])
        print('Chromium', cls.browser.version, '| offline /license/status')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(locale='zh-CN', service_workers='block',
                                                viewport={'width': 320, 'height': 568})
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.context.route('**/*', self.route)
        self.page.goto(BASE + '/license/status')
        self.page.fill('#q-user', 'ui-fixture')
        self.state = self.page.locator('#account-state')
        self.out = self.page.locator('#out')

    def tearDown(self):
        self.context.close()
        self.assertEqual([], self.errors, 'unexpected page error or network request')

    def route(self, route):
        req = route.request
        if req.method == 'GET' and req.url == BASE + '/license/status':
            return route.fulfill(content_type='text/html; charset=utf-8', body=HTML)
        if req.method == 'POST' and req.url == BASE + '/license/api/status/query':
            return route.fulfill(status=self.http, json=self.body)
        self.errors.append(req.method + ' ' + req.url)
        route.abort()

    def query(self, body, http=200):
        self.body, self.http = body, http
        with self.page.expect_response(BASE + '/license/api/status/query'):
            self.page.click('#qBtn')
        self.page.wait_for_function("""() => document.querySelector('#out').textContent ||
            document.querySelector('#account-state[data-state="error"]')""", timeout=2000)

    def capture(self, name):
        path = os.getenv('QFR_STATUS_PROOF_DIR')
        if path:
            self.page.evaluate("document.querySelector('#qBtn').scrollIntoView()")
            self.page.screenshot(path=str(Path(path) / (name + '.png')))
            if name in ('history-expired', 'permanent'):
                self.page.locator('.card').screenshot(path=str(Path(path) / (name + '-card.png')))

    def test_history_never_promises_restored_access(self):
        for status in ('密钥已过期', '试用已到期', '未激活', '正常'):
            with self.subTest(status=status):
                self.query(reply(status, history=True))
                if status == '密钥已过期':
                    self.capture('history-expired')
                text = self.page.locator('.card').inner_text()
                self.assertIn(status, text)
                self.assertIn('历史封禁记录', text)
                self.assertNotIn('现已恢复使用', text)
                self.assertEqual(self.page.locator('[data-state="restricted"]').count(), 0)

    def test_current_restrictions_precede_details_and_fit(self):
        cases = [
            ('frozen', 320, 568, 150, '已冻结', 'B8', False, False),
            ('permanent', 390, 280, 200, '已封禁', 'B7', True, True),
            ('timed', 820, 720, 100, '已封禁（3天）', 'B6', False, True),
        ]
        for name, width, height, zoom, status, code, permanent, history in cases:
            with self.subTest(case=name):
                self.page.set_viewport_size({'width': width, 'height': height})
                self.page.evaluate("s => document.documentElement.style.fontSize = s", f'{zoom}%')
                note = ('原因类别：B7（永久）' if permanent else '到期时间：2026/12/16')
                note += '。如对处理结果有异议，可提交申诉。'
                self.query(reply(status, note, active={'code': code, 'permanent': permanent}, history=history))
                self.capture(name)
                self.assertEqual(self.state.count(), 1, 'missing in-flow account status region')
                self.assertEqual(self.state.get_attribute('role'), 'status')
                self.assertEqual(self.state.get_attribute('data-state'), 'restricted')
                self.assertIn(status, self.state.inner_text())
                self.assertIn(note, self.state.text_content())
                self.assertNotIn('现已恢复使用', self.page.locator('.card').inner_text())
                self.assertEqual(self.page.locator('.card').text_content().count(note), 1)
                self.assertTrue(self.state.evaluate("""s => {
                    const c = getComputedStyle(s), bounds = s.getBoundingClientRect();
                    const [r,g,b] = c.color.match(/[0-9]+/g).map(Number);
                    return r > g && r > b && parseFloat(c.borderTopWidth) >= 1 &&
                        !['fixed','absolute','sticky'].includes(c.position) &&
                        bounds.top >= document.querySelector('#qBtn').getBoundingClientRect().bottom &&
                        bounds.bottom <= document.querySelector('#out').getBoundingClientRect().top &&
                        s.scrollWidth <= s.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
                        parseFloat(getComputedStyle(s.querySelector('strong')).fontSize) >=
                            parseFloat(getComputedStyle(document.documentElement).fontSize);
                }"""))

    def test_followup_query_removes_previous_restriction_and_escapes_text(self):
        self.query(reply('已冻结', '已暂停。', active={'permanent': False, 'code': 'B1'}))
        self.page.fill('#q-user', 'another-fixture')
        self.assertNotIn('已冻结', self.page.locator('.card').inner_text())
        self.query(reply('正常', '<b>核对说明</b>'))
        self.assertIn('<b>核对说明</b>', self.state.inner_text())
        self.assertNotEqual(self.state.get_attribute('data-state'), 'restricted')
        self.query({'ok': False, 'msg': '暂时无法查询'})
        self.assertEqual(self.state.inner_text(), '暂时无法查询')
        self.assertEqual(self.out.text_content(), '')

    def test_older_reply_cannot_replace_new_account_status(self):
        endpoint = BASE + '/license/api/status/query'
        held = []
        self.page.route(endpoint, lambda route: held.append(route), times=1)
        with self.page.expect_request(endpoint):
            self.page.click('#qBtn')
        self.page.fill('#q-user', 'another-fixture')
        self.query(reply('正常'))
        with self.page.expect_response(endpoint):
            held[0].fulfill(json=reply('已冻结', active={'code': 'B8', 'permanent': False}))
        self.page.wait_for_function('url => performance.getEntriesByName(url).length === 2', arg=endpoint)
        self.page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
        self.assertNotIn('已冻结', self.page.locator('.card').inner_text())
        self.assertIn('正常', self.page.locator('.card').inner_text())

    def test_active_restriction_never_displays_a_conflicting_normal_label(self):
        self.query(reply('正常', active={'code': 'B8', 'permanent': False}))
        self.assertNotIn('正常', self.page.locator('.card').inner_text())
        self.assertEqual(self.state.get_attribute('data-state'), 'restricted')

    def test_binding_limits_preserve_unlimited_zero_and_legacy_defaults(self):
        cases = [
            ('unlimited', {'pc': 7, 'mobile': 3, 'pcMax': None, 'mobileMax': None}, '7/不限', '3/不限'),
            ('legacy', {'pc': 1, 'mobile': 2}, '1/2', '2/2'),
            ('zero', {'pcUsed': 0, 'mobileUsed': 0, 'pcMax': 0, 'mobileMax': 0}, '0/0', '0/0'),
            ('mixed', {'pcUsed': 3, 'mobileUsed': 1, 'pcMax': 5, 'mobileMax': None}, '3/5', '1/不限'),
        ]
        for name, slots, pc, mobile in cases:
            with self.subTest(case=name):
                body = reply('正常')
                body['view']['slots'] = slots
                self.query(body)
                if name == 'unlimited':
                    self.capture(name)
                text = self.out.inner_text()
                self.assertIn('电脑 ' + pc, text)
                self.assertIn('移动设备 ' + mobile, text)
                self.assertNotIn('手机 ', text)
                self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth'))

    def test_http_failure_never_presents_success_as_current(self):
        self.query(reply('已冻结', active={'permanent': False, 'code': 'B8'}), http=503)
        self.assertNotIn('已冻结', self.page.locator('.card').inner_text())
        self.assertEqual(self.state.get_attribute('data-state'), 'error')
        self.assertEqual(self.out.text_content(), '')


if __name__ == '__main__':
    unittest.main(verbosity=2)

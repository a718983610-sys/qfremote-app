"""Check the 3.0 API page is usable by default and shows per-account permission switches.

Route fixture only: no real API key is issued and no real control/registration is performed.
"""
import argparse, json, mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

parser = argparse.ArgumentParser()
for k in ('web', 'chromium', 'out'):
    parser.add_argument(k, type=Path)
a = parser.parse_args()
origin = 'https://api-default-on.invalid'
ITEMS = ['screen', 'input', 'clipboard', 'files', 'audio', 'system']
results = []
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=str(a.chromium), args=['--no-sandbox'],
                                 ignore_default_args=['--disable-dev-shm-usage'])
    for width, theme in ((390, 'dark'), (1280, 'light')):
        page = browser.new_page(viewport={'width': width, 'height': 900}, color_scheme=theme, accept_downloads=True)
        blocked = []
        def route(r):
            u = urlsplit(r.request.url)
            if u.scheme + '://' + u.netloc != origin:
                return r.abort()
            if r.request.method == 'GET' and u.path == '/api/lea/v1/keys':
                return r.fulfill(json={'ok': True, 'keys': []})
            if r.request.method == 'GET' and u.path == '/api/lea/v1/permissions':
                return r.fulfill(json={'ok': True, 'generation': 0,
                                       'settings': {'master': True, 'items': {k: True for k in ITEMS}}})
            if r.request.method != 'GET' or u.path.startswith(('/api/lea/', '/license/api/qfcore/', '/api/qfr-')):
                blocked.append((r.request.method, u.path)); return r.abort()
            if u.path == '/license/api/me':
                return r.fulfill(json={'ok': True, 'username': 'fixture', 'hasKey': True, 'webEnabled': True,
                                       'decision': {'allow': True, 'code': 'OK'}})
            if u.path == '/home/api/stats':
                return r.fulfill(json={'ok': True, 'displayName': 'fixture', 'devices': []})
            name = u.path.lstrip('/') or 'index.html'
            f = (a.web / name).resolve()
            if f.is_relative_to(a.web.resolve()) and f.is_file():
                return r.fulfill(path=f, content_type=mimetypes.guess_type(name)[0])
            return r.fulfill(status=404, body='')
        page.route('**/*', route)
        page.route_web_socket('**/*', lambda s: s.close())
        page.goto(origin + '/#apikeys')
        expect(page.get_by_role('heading', name='API 密钥')).to_be_visible()
        expect(page.locator('#ak-perms')).to_be_visible()
        for key in ['master'] + ITEMS:
            expect(page.locator('input[data-perm="%s"]' % key)).to_be_checked()
        expect(page.locator('#ak-gen')).to_be_enabled()
        expect(page.locator('#ak-pw')).to_have_count(0)
        expect(page.get_by_text('无需人工白名单、站长审批或重复输入密码', exact=False)).to_be_visible()
        expect(page.get_by_text('所有用户默认全开', exact=False)).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.locator('#view').screenshot(path=a.out / f'API页-{width}-{theme}-默认全开.png', animations='disabled')
        results.append({'width': width, 'theme': theme, 'default_all_on': 'pass',
                        'generate_without_extra_password': 'pass', 'unexpected_calls': blocked})
        assert blocked == [], blocked
        page.close()
    browser.close()
print(json.dumps({'fixture_only': True, 'real_registration_or_bridge': False, 'results': results},
                 ensure_ascii=False, indent=2))

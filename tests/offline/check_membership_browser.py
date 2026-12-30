"""Run the real web shell read-only in a browser against an in-memory synthetic session.
No real account, identity provider, production data or external service is accessed.
Usage: python check_membership_browser.py --webapp PATH --chromium PATH --out PATH
"""
import argparse, collections, hashlib, http.cookies, http.server, json, mimetypes, secrets, threading
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import TimeoutError as PlaywrightTimeout, sync_playwright
TITLE = '普通与 Pro 权益对比'
HEADINGS = ['普通会员', 'Pro 会员', '积分与有效期', '计费与查询']
WORDS = ['¥2／1天、¥6／7天、¥9.9／30天。永久套餐已下架，不能新购', 'Pro 三档金额为 ¥2、¥6、¥18', '2000 积分可兑换 7 天 Pro', '服务端按双余额正式合同核算']

def run(webapp, chromium, out, container_no_sandbox=False):
    webapp = webapp.resolve()
    out = out.resolve()
    if out == webapp or webapp in out.parents:
        raise ValueError('Use a new evidence directory outside the application tree')
    out.mkdir(exist_ok=False, parents=True)
    manifest = json.loads((webapp / 'ASSETS.json').read_text())['files']
    logical = {'app.css', 'session.css', 'app.js', 'qf-schema.js', 'qf-runtime.js', 'qf-ui.js', 'qf-tokens.css', 'favicon.ico'}
    if not logical <= manifest.keys():
        raise ValueError('Incomplete web asset map')
    allowed = {'index.html', 'assets/avatar-placeholder.svg'} | {manifest[x] for x in logical}
    if any((Path(n).is_absolute() or '..' in Path(n).parts or n.startswith('.') for n in allowed)):
        raise ValueError('Unsafe asset name')
    if any((webapp not in (webapp / n).resolve().parents or not (webapp / n).is_file() for n in allowed)):
        raise ValueError('Manifest asset is missing or resolves outside webapp')
    logs = []
    errors = []
    blocked = []
    checks = []
    fixtures = {}
    screens = []

    def assert_case(name, cond, evidence=None):
        checks.append({'name': name, 'status': 'PASS' if cond else 'FAIL', 'evidence': evidence})

    class Fixture(http.server.BaseHTTPRequestHandler):

        def log_message(self, *args):
            pass

        def send(self, status, body=b'', mime='application/json; charset=utf-8', cookie=None):
            if isinstance(body, dict):
                body = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Security-Policy', "connect-src 'self'; frame-src 'none'; object-src 'none'; worker-src 'none'")
            if cookie:
                self.send_header('Set-Cookie', cookie)
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            path = urlsplit(self.path).path
            name = path.strip('/') or 'index.html'
            if name in allowed and path in ('/', '/' + name):
                self.send(200, (webapp / name).read_bytes(), mimetypes.guess_type(name)[0] or 'application/octet-stream')
                return
            c = http.cookies.SimpleCookie(self.headers.get('Cookie', ''))
            key = c['qa'].value if 'qa' in c else None
            user = next((name for name, info in fixtures.items() if key and info['session'] == key), None)
            status = 200
            d = {}
            if path == '/health':
                d = {'ok': True}
            elif path == '/license/api/me':
                if not user:
                    status = 401
                    d = {'ok': False}
                else:
                    d = {'ok': True, 'username': user, 'displayStatus': '正常', 'hasKey': True, 'activeBan': None, 'webEnabled': user == 'member-qa', 'planName': '普通会员', 'decision': {'allow': True} if user == 'member-qa' else {'allow': False, 'code': 'G4'}}
            elif path == '/home/api/stats' and user:
                d = {'ok': True, 'displayName': '本地验收样本', 'isAdmin': False}
            else:
                status = 404
                d = {'ok': False}
            logs.append([self.command, path, status])
            self.send(status, d)

        def do_POST(self):
            path = urlsplit(self.path).path
            size = int(self.headers.get('Content-Length', '0'))
            if path == '/qf-login' and 0 <= size < 2048:
                fields = parse_qs(self.rfile.read(size).decode())
                name = fields.get('username', [''])[0]
                pw = fields.get('password', [''])[0]
                if name in fixtures and secrets.compare_digest(pw, fixtures[name]['pw']):
                    logs.append(['POST', path, 200])
                    self.send(200, b'', 'text/html', f"qa={fixtures[name]['session']}; HttpOnly; SameSite=Strict; Path=/")
                    return
            logs.append(['POST', path, 403])
            self.send(403, {'ok': False})
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    origin = f'http://127.0.0.1:{server.server_port}'
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch(executable_path=chromium, chromium_sandbox=not container_no_sandbox, args=['--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1', '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1'])
            engine = b.version
            # New profiles exercise product login; no restored cookie, DOM change or seeded storage.
            for w, h, scheme, name in [(1440, 900, 'light', 'desktop-light'), (390, 844, 'dark', 'mobile-dark'), (320, 740, 'light', 'small-light'), (390, 844, 'light', 'denied')]:
                ctx = b.new_context(viewport={'width': w, 'height': h}, is_mobile=w < 800, has_touch=w < 800, color_scheme=scheme, service_workers='block')

                def restrict(r):
                    if r.request.url.startswith(origin + '/'):
                        r.continue_()
                    else:
                        blocked.append(urlsplit(r.request.url).scheme)
                        r.abort()
                ctx.route('**/*', restrict)
                p = ctx.new_page()
                p.set_default_timeout(5000)
                p.on('pageerror', lambda exc: errors.append(str(exc)[:200]))
                user = 'denied-qa' if name == 'denied' else 'member-qa'
                fixtures[user] = {'pw': secrets.token_hex(20), 'session': secrets.token_hex(16)}
                flag = lambda label, ok, ev=None: assert_case(name + ':' + label, ok, ev)
                start = len(logs)
                p.goto(origin + '/')
                p.locator('#loginForm').wait_for(state='visible')
                summary = p.get_by_text(TITLE, exact=True)
                flag('匿名只见登录', p.locator('#shellRoot').is_hidden() and (not summary.is_visible()) and (['GET', '/license/api/me', 401] in logs[start:]))
                p.locator('#li-user').fill(user)
                p.locator('#li-pass').fill(fixtures[user]['pw'])
                p.locator('#li-rem').uncheck()
                p.locator('#li-btn').click()
                if name == 'denied':
                    p.get_by_text('网页版尚未开通', exact=True).first.wait_for()
                    flag('已认证但网页权益拒绝时保留限制说明', p.locator('#shellRoot').is_hidden() and (not summary.is_visible()))
                    ctx.close()
                    continue
                p.locator('#shellRoot').wait_for(state='visible')
                p.locator('#view h1').wait_for()
                flag('原生登录成功后正常壳出现', p.locator('#authRoot').is_hidden() and ['POST', '/qf-login', 200] in logs[start:] and (['GET', '/license/api/me', 200] in logs[start:]) and (['GET', '/home/api/stats', 200] in logs[start:]))
                el = p.locator('#shellRoot details.membership-info')
                sumloc = el.locator('summary')
                flag('唯一可见默认折叠', el.count() == 1 and sumloc.is_visible() and (el.get_attribute('open') is None))
                sumloc.scroll_into_view_if_needed()
                size = sumloc.bounding_box()
                flag('44px触控或键盘目标', min(size['height'], size['width']) >= 44, {'width': size['width'], 'height': size['height']})
                before = len(logs)
                if name == 'desktop-light':
                    sumloc.focus()
                    p.keyboard.press('Enter')
                else:
                    sumloc.tap()
                texts = el.locator('dd').all_text_contents()
                flag('真实操作展开并显示四项合同', el.get_attribute('open') is not None and el.locator('dt').all_text_contents() == HEADINGS and (len(texts) == 4) and all((s in v for s, v in zip(WORDS, texts))) and all((x.is_visible() for x in el.locator('dd').all())))
                flag('无购买或提交控件', el.locator('form,input,button,a,iframe').count() == 0, hashlib.sha256('\n'.join(texts).encode()).hexdigest())
                flag('不出现左右越界', p.evaluate('document.documentElement.scrollWidth<=window.innerWidth'))
                # Wait for the shell's *own* transient login toast to clear; perform a real wheel scroll.
                p.locator('#toasts .toast').first.wait_for(state='hidden', timeout=6500)
                p.mouse.move(w // 2, h // 2)
                p.mouse.wheel(0, 4000)
                bottom_line = """() => {
                    const dd = document.querySelector('details.membership-info dd:last-child');
                    const range = document.createRange(), last = dd.lastChild;
                    range.setStart(last, last.length - 1); range.setEnd(last, last.length);
                    const b = range.getBoundingClientRect(), x = b.x + b.width/2, y = b.y + b.height/2;
                    return dd.contains(document.elementFromPoint(x, y));
                }"""
                try:
                    p.wait_for_function(bottom_line, timeout=2000)
                except PlaywrightTimeout:
                    pass
                flag('实际滚动后末条正文的最后字符未被导航遮住', p.evaluate(bottom_line))
                f = out / (name + '-disclosure.png')
                el.screenshot(path=str(f), animations='disabled')
                screens.append({'file': f.name, 'sha256': hashlib.sha256(f.read_bytes()).hexdigest()})
                if name == 'desktop-light':
                    p.keyboard.press('Space')
                else:
                    sumloc.tap()
                flag('实际操作可收起', el.get_attribute('open') is None and (not el.locator('dd').first.is_visible()))
                mutations = [e[:2] for e in logs[before:] if e[0] not in ['GET', 'HEAD']]
                flag('展开收起没有提交交易或业务请求', not mutations, mutations)
                ctx.close()
            b.close()
        assert_case('页面无未捕获JS异常', not errors, errors)
        assert_case('无外站请求获放行', not blocked, {'attemptsBlocked': len(blocked), 'schemes': sorted(set(blocked))})
    finally:
        server.shutdown()
        server.server_close()
        t.join()
    result = {'method': 'fresh browser + real tracked assets + loopback synthetic users; no production', 'engine': engine, 'checks': checks, 'source': {n: hashlib.sha256((webapp / n).read_bytes()).hexdigest() for n in sorted(allowed)}, 'requestCounts': {f'{m} {p} {s}': n for (m, p, s), n in collections.Counter(map(tuple, logs)).items()}, 'screenshots': screens}
    # Retain request counts and input checksums, never passwords or cookies.
    (out / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(len(checks), 'checks;', [(x['name'], x['evidence']) for x in checks if x['status'] != 'PASS'])
    return int(any((x['status'] != 'PASS' for x in checks)))
if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--webapp', type=Path, required=True)
    parser.add_argument('--chromium', required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--container-no-sandbox', action='store_true', help='Use only inside an already isolated disposable container')
    a = parser.parse_args()
    raise SystemExit(run(a.webapp, a.chromium, a.out, a.container_no_sandbox))

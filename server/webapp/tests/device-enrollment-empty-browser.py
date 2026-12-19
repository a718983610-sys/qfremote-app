"""Offline product shell regression. No sign-in, enrollment or device traffic leaves the fixture."""
import argparse, json, mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

p = argparse.ArgumentParser()
for arg in ('web', 'chromium', 'out'):
    p.add_argument(arg, type=Path)
a = p.parse_args()
a.out.mkdir(exist_ok=True, parents=True)
origin = 'https://device-fixture.invalid'
calls, results = [], []
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=str(a.chromium), args=['--no-sandbox'],
                          ignore_default_args=['--disable-dev-shm-usage'])
    for width in (390, 1280):
        page = b.new_page(viewport={'width':width,'height':800},color_scheme='dark' if width==390 else 'light',accept_downloads=True)
        status = 200
        devices = []
        def route(r):
            u = urlsplit(r.request.url)
            if u.scheme+'://'+u.netloc != origin:
                return r.abort()
            if u.path == '/license/api/me':
                return r.fulfill(json={'ok':True,'username':'fixture','hasKey':True,'webEnabled':True,
                                       'decision':{'allow':True,'code':'OK'}})
            if u.path == '/license/api/qfcore/directory':
                calls.append(r.request.method)
                return r.fulfill(status=status,
                                 json={'ok':True,'schema':'qfr.product-session.v1','devices':devices,
                                       'nextAfter':None} if status==200 else {'ok':False,'code':'UNAUTHENTICATED' if status==401 else 'UNAVAILABLE'},
                                 headers={'cache-control':'no-store'})
            if u.path == '/home/api/stats':
                return r.fulfill(json={'ok':True,'displayName':'fixture','devices':[]})
            name = u.path.lstrip('/') or 'index.html'
            asset = (a.web / name).resolve()
            if asset.is_relative_to(a.web.resolve()) and asset.is_file():
                return r.fulfill(path=asset, content_type=mimetypes.guess_type(name)[0])
            return r.fulfill(status=404,json={})
        page.route('**/*',route)
        page.goto(origin+'/#devices')
        panel = page.locator('#qfProductDirectory')
        expect(panel.get_by_text('当前没有可展示的已授权设备。',exact=True)).to_be_visible()
        empty = panel.locator('#qfProductEnrollmentHelp')
        expect(empty.get_by_text('在要被控的电脑上完成登记',exact=True)).to_be_visible(timeout=2000)
        expect(empty.get_by_text('这页不会自动绑定设备',exact=False)).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        expect(panel.locator('[data-qf-product-row]')).to_have_count(0)
        panel.screenshot(path=a.out/f'设备目录空状态-{width}.png')
        status = 503
        panel.locator('#qfProductRefresh').click()
        expect(panel.get_by_text('设备目录暂未就绪',exact=False)).to_be_visible()
        expect(empty).to_have_count(0)
        status = 200
        devices = [{'id':'FIXTURE-PC','name':'隔离演示设备','platform':'Windows','online':False,'busy':False}]
        panel.locator('#qfProductRefresh').click()
        expect(panel.get_by_text('隔离演示设备',exact=True)).to_be_visible()
        expect(empty).to_have_count(0)
        expect(panel.get_by_text('离线',exact=True)).to_be_visible()
        manual = panel.get_by_role('button',name='下载设备说明：隔离演示设备')
        expect(manual).to_be_visible(timeout=1800)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        with page.expect_download() as pending:
            manual.click()
        downloaded=pending.value
        assert downloaded.suggested_filename=='QFRemote-设备接入说明.md'
        guide=Path(downloaded.path()).read_text()
        assert 'FIXTURE-PC' in guide and '不含密钥' in guide and '尚未开放' in guide
        assert 'fixture@' not in guide
        panel.screenshot(path=a.out/f'设备专属说明入口-{width}.png',animations='disabled')
        status = 401
        panel.locator('#qfProductRefresh').click()
        expect(panel.get_by_text('登录状态已失效',exact=False)).to_be_visible()
        expect(panel.locator('[data-qf-product-row]')).to_have_count(0)
        expect(empty).to_have_count(0)
        expect(manual).to_have_count(0)
        results.append({'width':width,'verifiedEmpty':'pass','directoryUnavailable':'pass',
                        'offlineDevice':'pass','deviceManual':'downloaded without credential','expiredLoginClearsRows':'pass'})
        page.close()
    b.close()
assert calls == ['POST']*8, calls
print(json.dumps(results,ensure_ascii=False,indent=2))

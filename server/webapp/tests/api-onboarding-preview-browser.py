"""Check the 3.0 API page in a route fixture: no API issuance or control."""
import argparse, json, mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

parser=argparse.ArgumentParser()
for k in ('web','chromium','out'):
    parser.add_argument(k,type=Path)
a=parser.parse_args()
origin='https://api-preview.invalid'
results=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=str(a.chromium),args=['--no-sandbox'],
                         ignore_default_args=['--disable-dev-shm-usage'])
    for width,theme in ((390,'dark'),(1280,'light')):
        page=b.new_page(viewport={'width':width,'height':900},color_scheme=theme,accept_downloads=True)
        blocked=[]
        def route(r):
            u=urlsplit(r.request.url)
            if u.scheme+'://'+u.netloc!=origin: return r.abort()
            if r.request.method!='GET' or u.path.startswith(('/api/lea/','/license/api/qfcore/','/api/qfr-')):
                blocked.append((r.request.method,u.path));return r.abort()
            if u.path=='/license/api/me':
                return r.fulfill(json={'ok':True,'username':'fixture','hasKey':True,'webEnabled':True,
                                       'decision':{'allow':True,'code':'OK'}})
            if u.path=='/home/api/stats':
                return r.fulfill(json={'ok':True,'displayName':'fixture','devices':[]})
            name=u.path.lstrip('/') or 'index.html'
            f=(a.web/name).resolve()
            if f.is_relative_to(a.web.resolve()) and f.is_file():
                return r.fulfill(path=f,content_type=mimetypes.guess_type(name)[0])
            return r.fulfill(status=404,body='')
        page.route('**/*',route);page.route_web_socket('**/*',lambda s:s.close())
        page.goto(origin+'/#apikeys')
        expect(page.get_by_role('heading',name='API 密钥')).to_be_visible()
        expect(page.get_by_text('3.0 API 桥接尚未开放',exact=True)).to_be_visible()
        actions=page.locator('#qfr-api-preview-actions')
        generate=actions.get_by_role('button',name='生成 API 密钥')
        guide=actions.get_by_role('button',name='下载 API 说明书（预览）',exact=True)
        expect(generate).to_be_disabled(timeout=2000)
        expect(guide).to_be_enabled()
        expect(page.get_by_text('说明书不含密钥',exact=False)).to_be_visible()
        expect(page.locator('#qfr-api-preview-status')).to_contain_text('不含账号或设备编号')
        explain=page.get_by_role('link',name='区分预览说明与设备专属说明书',exact=True)
        expect(explain).to_have_attribute('href','https://qfremote.top/help/#api-manual-preview')
        g,d=generate.bounding_box(),guide.bounding_box()
        assert abs(g['y']-d['y'])<=3 and d['x']>=g['x']+g['width']
        assert min(g['height'],d['height'])>=44
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        guide.focus()
        with page.expect_download() as pending:
            page.keyboard.press('Enter')
        download=pending.value
        assert download.suggested_filename=='QFRemote-API预览说明书.md'
        manual=Path(download.path()).read_text()
        assert '不含账号标识和设备 ID' in manual and '正式 AI 桥接尚未开放' in manual and '凭据设置' in manual and '不是可执行脚本' in manual
        assert blocked==[],blocked
        guide.blur()
        page.locator('#view').screenshot(path=a.out/f'API页-{width}-{theme}-离线.png',animations='disabled')
        results.append({'width':width,'adjacent':'pass','guide_download_by_keyboard':'pass',
                        'generate_disabled':'pass','credential_or_legacy_calls':blocked})
        page.close()
    b.close()
print(json.dumps({'fixture_only':True,'real_registration_or_bridge':False,'results':results},ensure_ascii=False,indent=2))

"""Browser receipt for a harmless local fixture file. No real upload or delivery."""
import argparse,hashlib,json,mimetypes,time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
p=argparse.ArgumentParser()
for n in ('web','chromium','out'):p.add_argument(n,type=Path)
a=p.parse_args()
origin='https://inbox-fixture.invalid'
content='QFRemote read-only inbox fixture\n'.encode()
item='fixture-file-001'; filename='隔离样件.txt'
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=str(a.chromium),args=['--no-sandbox'],
        ignore_default_args=['--disable-dev-shm-usage'])
    page=b.new_page(viewport={'width':390,'height':850},accept_downloads=True)
    sent=[];got=[];alerts=[]
    page.on('pageerror',lambda e:alerts.append(str(e)))
    def route(r):
        u=urlsplit(r.request.url)
        if u.scheme+'://'+u.netloc!=origin:return r.abort()
        verb=r.request.method
        if u.path=='/license/api/me':
            return r.fulfill(json={'ok':True,'username':'fixture','hasKey':True,'webEnabled':True,
                                   'decision':{'allow':True,'code':'OK'}})
        if u.path=='/home/api/stats':
            return r.fulfill(json={'ok':True,'displayName':'fixture','devices':[]})
        if u.path=='/license/api/files/inbox':
            return r.fulfill(json={'ok':True,'files':[] if sent else [{'id':item,'filename':filename,
                'size':len(content),'expiresAt':int(time.time()*1000)+3600000}]})
        if u.path=='/license/api/files/audit':
            return r.fulfill(json={'ok':True,'audit':[]})
        if u.path=='/license/api/files/sent':
            return r.fulfill(json={'ok':True,'files':[]})
        if u.path=='/license/api/files/'+item+'/download' and verb=='GET':
            got.append(verb)
            return r.fulfill(body=content,status=200,headers={'content-length':str(len(content)),
                'content-type':'application/octet-stream','cache-control':'no-store'})
        if u.path=='/license/api/files/'+item+'/ack' and verb=='POST':
            sent.append(verb)
            return r.fulfill(json={'ok':True,'id':item,'status':'delivered'})
        if verb!='GET':alerts.append('unexpected write');return r.abort()
        f=(a.web / (u.path.lstrip('/') or 'index.html')).resolve()
        if f.is_relative_to(a.web.resolve()) and f.is_file():
            return r.fulfill(path=f,content_type=mimetypes.guess_type(f.name)[0])
        return r.fulfill(status=404,json={'ok':False})
    page.route('**/*',route)
    page.goto(origin+'/#files')
    download=page.get_by_role('button',name='下载 '+filename)
    for answer in ('还没保存','已保存，标记送达'):
        expect(download).to_be_visible()
        with page.expect_download() as handle:
            download.click()
        file=handle.value
        assert file.suggested_filename==filename and Path(file.path()).read_bytes()==content
        dialog=page.get_by_role('heading',name='确认已保存')
        expect(dialog).to_be_visible()
        assert sent==[]
        page.screenshot(path=a.out/('文件确认前.png' if answer=='还没保存' else '文件重下确认.png'))
        page.get_by_role('button',name=answer,exact=True).click()
        expect(dialog).to_have_count(0)
    expect(page.get_by_text('文件已下载，送达回执已确认。',exact=True)).to_be_visible()
    expect(download).to_have_count(0)
    page.screenshot(path=a.out/'本地文件-回执确认.png')
    assert sent==['POST'] and got==['GET','GET'] and not alerts,alerts
    b.close()
print(json.dumps({'download_sha256':hashlib.sha256(content).hexdigest(),
    'downloads':len(got),'ack_only_after_confirm':True,'ack_count':len(sent),
    'scope':'browser and synthetic control inbox; not host file send'},indent=2))

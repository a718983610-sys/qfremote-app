"""Run in the repository root against the patched candidate. Offline, no accounts."""
from pathlib import Path
import tempfile,shutil,runpy,re,subprocess,collections,json

root=Path(__file__).resolve().parents[2]
site=root/'website/official'
ledger=runpy.run_path(str(root/'qa/audit-20261213/check-site-shot-ledger.py'))
static=runpy.run_path(str(root/'tools/release/check_website.py'))['check']
check=ledger['check']
counts=collections.Counter()
def reject(path,old,new,tag,checker):
    data=path.read_bytes()
    if isinstance(old,str):
        old,new=old.encode(),new.encode()
    assert old in data,(path.name,tag,old)
    path.write_bytes(data.replace(old,new,1))
    try:
        checker()
    except ValueError:
        counts[tag]+=1
    else:
        raise AssertionError((path,tag,old,'false accept'))
    finally:
        path.write_bytes(data)

with tempfile.TemporaryDirectory(prefix='qfremote-offline-') as temp:
    box=Path(temp)
    test=box/'website/official'
    shutil.copytree(site,test)
    release=Path('server/meshcentral/public/release.json')
    (box/release).parent.mkdir(parents=True)
    shutil.copy2(root/release,box/release)
    check(test);static(box)
    # Mutate only copies; one fault at a time; all others restored.
    c=lambda:check(test)
    d=lambda:static(box)
    md=test/'SHOTS.md'
    for slot,(group,caption,alt) in ledger['SHOTS'].items():
        page=test/ledger['PAGES'][slot[0]]
        png,=(test/'assets/shots').glob(slot+'-*.png')
        data=png.read_bytes()
        reject(png,data,data+b'\0','PNG changed, header intact',c)
        row,=re.findall(r'^\| '+slot+r' \| .+$',md.read_text(),re.M)
        reject(md,row,row.replace('未见','已独立签认'),'invented signoff',c)
        reject(md,row,row.replace(group,'真机实拍'),'misstated source',c)
        label='图位 '+slot+' · 3.0 预览 · '+caption
        reject(page,label,label.replace(caption,'实机成功'),'caption upgrade',c)
        reject(page,'QFRemote 3.0 '+alt,'QFRemote 3.0 真机正式截图','false alt',c)
        reject(page,'<img alt="QFRemote 3.0 '+alt,'<img srcset="/other.png" alt="QFRemote 3.0 '+alt,'alternate source',c)
    download=test/'download/index.html'
    pricing=test/'pricing/index.html'
    for entry in [json.loads((box/release).read_text()),json.loads((box/release).read_text())['android']]:
        sha=entry['sha256']
        for old,new in [(f'data-copy="{sha}"','data-copy="invalid"'),('>'+sha+'</code>','>'+'0'*64+'</code>'),(entry['url'],'https://app.qfremote.top/dl/invalid.ipa'),(f"{entry['size']:,} B","0 B"),('>'+entry['url'].split('/')[-1]+'</dd>','>file.ipa</dd>')]:
            reject(download,old,new,'package mismatches',d)
    for path,old,new in [
        (download,'检查新的到期日','AltStore 会自动续签'),
        (download,'发布时间待确认','随 3.0 发布'),
        (download,'请先备份重要数据','数据不丢'),
        (download,'#apple-install-guide','#not-there'),
        (download,'/changelog/#v3-0-0','/dl/unapproved.ipa'),
        (download,'待正式包公布','98 MiB'),
        (download,'<b>v2.4.4</b>','<b>v3.0.0</b>'),
        (pricing,'</span>9.9</div>','</span>99</div>'),
        (pricing,'合计 2 台' ,'合计 1 台'),
        (pricing,'5000 积分，当前不可兑换','5000 积分，已开放'),
        (pricing,'不按密钥叠加','一枚密钥仅可绑定'),
        (pricing,'绑定台数不限','不限设备数量'),
        (pricing,'普通会员仍在有效期内','自动降级为普通权益'),
        (test/'3.0/index.html','3.0 尚未正式发布','3.0 正式发布'),
        (test/'help/index.html','https://app.qfremote.top/terms','https://app.qfremote.top'),
        (test/'3.0/index.html','https://app.qfremote.top/privacy','https://app.qfremote.top'),
        (test/'changelog/index.html','最新发布记录','最新 3.0'),
    ]:
        reject(path,old,new,'claims/targets/permission',d)
    check(test);static(box)
print('Rejected independent mutations:',dict(counts),'total',sum(counts.values()))
for page in site.rglob('*.html'):
    base=subprocess.check_output(['git','show','02135558:'+str(page.relative_to(root))],cwd=root).decode()
    current=page.read_text()
    for regex in [r'(?:href|src|data-copy)="[^"]+"',r'<a [^>]*class="button[^>]+>.*?</a>',r'2026-\d\d-\d\d',r'<h1>.*?</h1>']:
        assert re.findall(regex,base,re.S)==re.findall(regex,current,re.S),(page.name,regex)
print('7 pages: unchanged URL, image source, copy value, button CTA, date and H1 sequences vs 02135558.')

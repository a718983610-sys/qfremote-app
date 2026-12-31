import json,urllib.request,re,pathlib
def get(u):
 req=urllib.request.Request(u,headers={'User-Agent':'gate6'})
 with urllib.request.urlopen(req,timeout=20) as r: return r.status,r.headers,r.read()
fails=[]
def chk(n,c):
 print(('PASS ' if c else 'FAIL ')+n)
 if not c: fails.append(n)
_,_,b=get('https://app.qfremote.top/release.json'); rel=json.loads(b)
_,_,b=get('https://qfremote.top/product.json'); prod=json.loads(b)
_,_,b=get('https://qfremote.top/download/'); page=b.decode('utf8','ignore')
chk('release=product version',rel['version']==prod['version']=='2.4.4')
for plat,rk in [('windows',rel),('android',rel['android'])]:
 p=prod['platforms'][plat]
 chk(plat+' url/size/sha align',p['downloadUrl']==rk['url'] and p['sizeBytes']==rk['size'] and p['sha256']==rk['sha256'])
 chk(plat+' page url+sha+size',p['downloadUrl'] in page and p['sha256'] in page and f"{p['sizeBytes']:,}" in page)
 req=urllib.request.Request(p['downloadUrl'],method='HEAD',headers={'User-Agent':'gate6'})
 with urllib.request.urlopen(req,timeout=20) as r: chk(plat+' live HEAD size',r.status==200 and int(r.headers['Content-Length'])==p['sizeBytes'])
chk('no 3.0 formal label',not re.search(r'正式版\s*3\.0|3\.0\s*正式版',page))
chk('apple coming', '敬请期待' in page)
print('FAILURES',fails)
raise SystemExit(1 if fails else 0)

"""Exercise actual Chrome profile font settings on one local, passive article."""
from html import escape, unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile

BASE = "53fa8f8f8ad03583696c5d6e75642415ff494cab"
PAGE = "website/live-snapshot-20261230/channels/index.html"
CHECK = "ops/integrate-20261230/check-channel-reading-size.py"
WORKFLOW = ".github/workflows/website-reading-size-20261231.yml"
def git(*args):
    return sp.check_output(["git", *args])
base = git("show", f"{BASE}:{PAGE}").decode("utf-8")
now = Path(PAGE).read_bytes().decode("utf-8")
files = set(filter(None,git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0")))
assert files <= {PAGE,CHECK,WORKFLOW}, sorted(files)
print("HEAD",git("rev-parse","HEAD").decode().strip())
print("CHANGED_FILES", *sorted(files), sep="\n")
class Static(HTMLParser):
    tags=set("html head meta title style body main span h1 h2 h3 p div section b table tr th td ul li small".split())
    def handle_starttag(self,tag,attrs):
        assert tag in self.tags, tag
        assert not any(k.casefold().startswith("on") or k in {"href","src","action","srcdoc","style"} for k,v in attrs), attrs
for source in (base,now):
    Static().feed(source)
    assert not re.search(r"url\s*\(|@import\b|</script",source,re.I)
def unpack(s):
    return s.split("<style>")[0], s.split("<style>")[1].split("</style>")[0], s.split("</style>")[1]
bh,bc,bb=unpack(base); nh,nc,nb=unpack(now)
assert bh==nh and bb==nb, "HTML (copy, markup, links) changed"
# Only upgrade existing font lengths; alternatives must not change the geometry or palette.
expected = re.sub(r"(font(?:-size)?:)(\d+)px",lambda m:m[1]+format(int(m[2])/16,"g")+"rem",bc)
exact = nc==expected
print("ALL_HTML_MARKUP_TEXT_LINKS_IDENTICAL PASS")
print("OTHER_REPOSITORY_FILES_UNCHANGED PASS")
print("FONT_SIZE_UNITS_ONLY", "PASS" if exact else "NOT_APPLIED")
browser=next((p for n in ("google-chrome","google-chrome-stable","chromium","chromium-browser") if (p:=shutil.which(n))),None)
assert browser, "No installed Chromium"
print("BROWSER",sp.check_output([browser,"--version"],text=True).strip())
widths=(320,1024)
scopes={"BASE":base,"CURRENT":now}
selectors=["body","h1","h2","h3",".eyebrow",".lead","table",".tag",".note"]
js=r"""
function sample(f){
 const d=f.contentDocument,w=f.contentWindow;
 const keys=['body','h1','h2','h3','.eyebrow','.lead','table','.tag','.note'];
 const sizes={},boxes={};
 for(const k of keys){
   const e=d.querySelector(k); if(!e) throw Error('Missing '+k);
   const r=e.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) throw Error('Hidden '+k);
   sizes[k]=parseFloat(w.getComputedStyle(e).fontSize); boxes[k]=[r.x,r.y,r.width,r.height];
 }
 return {side:f.dataset.side,width:w.innerWidth,requested:+f.dataset.width,
         root:parseFloat(w.getComputedStyle(d.documentElement).fontSize), sizes,boxes,
         scroll:d.documentElement.scrollWidth,client:d.documentElement.clientWidth};
}
addEventListener('load',()=>document.getElementById('result').textContent=JSON.stringify([...document.querySelectorAll('iframe')].map(sample)));
"""
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    frames=''.join('<iframe sandbox="allow-same-origin" data-side="'+side+'" data-width="'+str(w)+'" style="display:block;width:'+str(w)+'px;height:12000px;border:0" srcdoc="'+escape(s,quote=True)+'"></iframe>' for side,s in scopes.items() for w in widths)
    f=root/"read.html"
    f.write_text('<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>'+frames+'<pre id="result">PENDING</pre><script>'+js+'</script>',encoding="utf-8")
    rows={}
    for pref in (16,24):
        profile=root/f"profile-{pref}"
        (profile/"Default").mkdir(parents=True)
        (profile/"Default"/"Preferences").write_text(json.dumps({"webkit":{"webprefs":{"default_font_size":pref}}}),encoding="utf-8")
        args=[browser,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-default-apps","--disable-sync","--host-resolver-rules=MAP * ~NOTFOUND","--window-size=1280,900","--virtual-time-budget=3500","--user-data-dir="+str(profile),"--dump-dom",f.as_uri()]
        out=sp.run(args,capture_output=True,text=True,timeout=90)
        assert out.returncode==0,(pref,out.returncode,out.stderr[-600:])
        m=re.search(r'<pre id="result">(.*?)</pre>',out.stdout,re.S)
        assert m and m.group(1)!="PENDING","No browser layout results"
        vals=json.loads(unescape(m.group(1)))
        assert len(vals)==4
        for v in vals:
            assert v["root"]==pref and v["width"]==v["requested"], ("Profile/viewport control failed",v)
            rows[v["side"],v["width"],pref]=v
            print("RENDER",v["side"],v["width"],"PROFILE",pref,"FONT_PX",json.dumps(v["sizes"],sort_keys=True),"PAGE_WIDTH",v["scroll"],"/",v["client"])
good={side:0 for side in scopes}
for w in widths:
    assert rows["BASE",w,16]["boxes"]==rows["CURRENT",w,16]["boxes"], ("Default-size geometry changed",w)
    print("DEFAULT_GEOMETRY_IDENTICAL",w,"PASS")
    for side in scopes:
        a,b=rows[side,w,16],rows[side,w,24]
        assert a["client"]==a["requested"] and b["client"]==b["requested"], "Unexpected layout viewport"
        n=sum(abs(1.5*a["sizes"][s]-b["sizes"][s])<0.01 for s in selectors)
        no_overflow=all(x["scroll"]<=x["client"]+1 for x in (a,b))
        print("USER_FONT_PREFERENCE",side,w,f"{n}/{len(selectors)}","NO_HORIZONTAL_OVERFLOW",no_overflow)
        good[side]+=int(n==len(selectors) and no_overflow)
assert good["BASE"]==0, "Original no longer reproduces"
print(f"BASE_READING_SIZE {good['BASE']}/2; CURRENT_READING_SIZE {good['CURRENT']}/2")
print("Static website reading only; not a live deployment or release acceptance.")
assert exact and good["CURRENT"]==2, "User large-text preference ignored or layout exceeded viewport"

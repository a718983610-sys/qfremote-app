"""Chrome's actual accessibility tree, for the passive help page's heading navigation only."""
from pathlib import Path
from html import unescape
import base64,json,os,re,shutil,socket,struct,subprocess as sp,tempfile,time,urllib.request,urllib.parse

BASE="01a9a7c132a97f044d3026f7649bab631ea49e1b"
SITE="website/live-snapshot-20261230/"
PAGE=SITE+"help/index.html"
CHECK="ops/integrate-20261230/check-help-heading-nav.py"
WF=".github/workflows/website-help-heading-nav-20261231.yml"
def git(*args):return sp.check_output(["git",*args])
old=git("show",BASE+":"+PAGE).decode()
new=Path(PAGE).read_bytes().decode()
before='<section id="faq" aria-label="常见问题">'
after='<section id="faq" aria-labelledby="faq-title">\n <h2 class="section-head" id="faq-title">常见问题</h2>'
assert old.count(before)==1 and 'id="faq-title"' not in old
exact=new==old.replace(before,after)
assert set(filter(None,git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0"))) <= {PAGE,CHECK,WF}
print("HEAD",git("rev-parse","HEAD").decode().strip())
print("SINGLE_FAQ_HEADING_SCOPE","PASS" if exact else "NOT_APPLIED")
print("OUTSIDE_HELP_HTML_UNCHANGED PASS")
assert re.findall(r'href="[^"]*"',old)==re.findall(r'href="[^"]*"',new)
print("ALL_LINKS_UNCHANGED PASS")
css_paths=("assets/site.css","assets/help.css","assets/continuity-f2029944f2.css","assets/subpages-0eccb4e5c3.css","assets/mobile-layout-26e2824d1164.css","assets/subpage-layout-2cf0b5ed90bb.css","assets/plan-accessible-f27dd4f6208b.css")
css="\n".join(Path(SITE+p).read_text() for p in css_paths)
assert not re.search(r'url\s*\(|@import\b|<script',css,re.I)
def doc(source):
    main=re.search(r'<main\b[\s\S]*?</main>',source).group()
    assert not re.search(r'<(?:script|form|iframe|img|object|embed|link|video|audio)\b|\s(?:on\w+|src|srcset|action|formaction)\s*=',main,re.I)
    # Do not follow or load any site URL. Existing FAQ disclosure elements remain native.
    main=re.sub(r'href="(?!#)[^"]*"', 'href="#"',main)
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>'+css+'</style><body data-mode="static">'+main+'</body></html>'
class Devtools:
    def __init__(self,url):
        u=urllib.parse.urlparse(url)
        assert u.hostname in ("127.0.0.1","localhost")
        self.s=socket.create_connection((u.hostname,u.port),timeout=20)
        self.f=self.s.makefile("rb")
        key=base64.b64encode(os.urandom(16)).decode()
        request=f"GET {u.path} HTTP/1.1\r\nHost: {u.netloc}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        self.s.sendall(request.encode())
        assert b" 101 " in self.f.readline()
        while self.f.readline()!=b"\r\n":pass
        self.i=0
    def send(self,op,data):
        n=len(data);mask=os.urandom(4)
        h=bytes((128|op,128|min(n,126))) if n<126 else bytes((128|op,128|126))+struct.pack("!H",n) if n<=65535 else bytes((128|op,128|127))+struct.pack("!Q",n)
        self.s.sendall(h+mask+bytes(v^mask[i%4] for i,v in enumerate(data)))
    def next(self):
        result=b""
        while True:
            a,b=self.f.read(2)
            fin,op,n=a>>7,a&15,b&127
            assert not b&128
            if n==126:n=struct.unpack("!H",self.f.read(2))[0]
            elif n==127:n=struct.unpack("!Q",self.f.read(8))[0]
            data=self.f.read(n)
            assert len(data)==n and op!=8
            if op==9:self.send(10,data);continue
            result+=data
            if fin:return json.loads(result)
    def call(self,method,params=None):
        self.i+=1
        self.send(1,json.dumps({"id":self.i,"method":method,"params":params or {}}).encode())
        while True:
            r=self.next()
            if r.get("id")==self.i:
                assert "error" not in r,r
                return r.get("result",{})
    def close(self):self.f.close();self.s.close()
browser=next((p for n in ("google-chrome","google-chrome-stable","chromium","chromium-browser") if (p:=shutil.which(n))),None)
assert browser
print("BROWSER",sp.check_output([browser,"--version"],text=True).strip())
def name(n):return n.get("name",{}).get("value","")
def role(n):return n.get("role",{}).get("value","")
def level(n):return next((v.get("value",{}).get("value") for v in n.get("properties",[]) if v.get("name")=="level"),None)
out={}
with tempfile.TemporaryDirectory(prefix="passive-help-") as tmp:
    d=Path(tmp)
    for side,source in (("BASE",old),("CURRENT",new)):
        page=d/(side+".html");page.write_text(doc(source))
        profile=d/side
        cmd=[browser,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps","--host-resolver-rules=MAP * ~NOTFOUND","--remote-debugging-port=0","--user-data-dir="+str(profile),page.as_uri()]
        with sp.Popen(cmd,stdout=sp.DEVNULL,stderr=sp.DEVNULL) as proc:
            dt=None
            try:
                for i in range(100):
                    port_file=profile/"DevToolsActivePort"
                    if port_file.exists():break
                    assert proc.poll() is None
                    time.sleep(.1)
                port=int(port_file.read_text().splitlines()[0])
                for i in range(100):
                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list",timeout=5) as resp:
                        matches=[x for x in json.load(resp) if x["type"]=="page" and x["url"]==page.as_uri()]
                    if matches:break
                    time.sleep(.1)
                assert matches,"Local document did not load"
                dt=Devtools(matches[0]["webSocketDebuggerUrl"])
                dt.call("Accessibility.enable")
                for w in (320,1024):
                    dt.call("Emulation.setDeviceMetricsOverride",{"width":w,"height":900,"deviceScaleFactor":1,"mobile":False})
                    dt.call("Runtime.evaluate",{"expression":"document.fonts.ready","awaitPromise":True})
                    ax=[n for n in dt.call("Accessibility.getFullAXTree")["nodes"] if not n.get("ignored")]
                    hs=[(level(n),name(n)) for n in ax if role(n)=="heading"]
                    regs=[name(n) for n in ax if role(n)=="region"]
                    # Use the actual rendered element and original disclosure structure.
                    expression="""(()=>{let d=document,h=d.querySelector('#faq h2'),q=d.querySelector('#faq .q-topics');let b=h?.getBoundingClientRect();return {width:innerWidth,scroll:d.documentElement.scrollWidth,questions:d.querySelectorAll('#faq-list details>summary').length,headingVisible:!!b&&b.width>0&&b.height>0&&b.left>=0&&b.right<=innerWidth&&b.bottom<=q.getBoundingClientRect().top+1,existingTitle:d.querySelector('h1').innerText}})()"""
                    layout=dt.call("Runtime.evaluate",{"expression":expression,"returnByValue":True})["result"]["value"]
                    row={"headings":hs,"regions":regs,"layout":layout}
                    print("CHROME_AX",side,w,json.dumps(row,ensure_ascii=False))
                    assert regs.count("常见问题")==1 and (1,"帮助中心") in hs and (2,"问题反馈与支持") in hs
                    assert layout["questions"]==11 and layout["width"]==w
                    out[side,w]=row
            finally:
                if dt:dt.close()
                proc.terminate()
                proc.wait(timeout=10)
passed={"BASE":0,"CURRENT":0}
for w in (320,1024):
    b=out["BASE",w];c=out["CURRENT",w]
    assert [h for h in c["headings"] if h!=(2,"常见问题")]==b["headings"]
    assert c["regions"]==b["regions"]
    for side in ("BASE","CURRENT"):
        r=out[side,w]
        ok=r["headings"].count((2,"常见问题"))==1 and r["layout"]["headingVisible"] and r["layout"]["scroll"]<=w+1
        print("FAQ_HEADING_NAV",side,w,"PASS" if ok else "FAIL")
        passed[side]+=int(ok)
print("BASE_HEADING_NAV",f"{passed['BASE']}/2","CURRENT_HEADING_NAV",f"{passed['CURRENT']}/2")
assert passed["BASE"]==0 and passed["CURRENT"]==2 and exact, "FAQ region missing from heading navigation"
print("PASSIVE_MARKETING_HELP_ONLY; FORMAL_ACCEPTANCE 0/8")

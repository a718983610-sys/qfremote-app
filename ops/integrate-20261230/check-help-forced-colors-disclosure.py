"""Offline Chrome pixel proof: FAQ disclosure glyphs in forced-colors mode."""
from pathlib import Path
import base64,json,os,re,shutil,socket,struct,subprocess as sp,tempfile,time,urllib.request,urllib.parse

BASE="aad1c34d8ac5dca56c4fb3353279fe759c90ed4f"
SITE="website/live-snapshot-20261230/"
PAGE=SITE+"help/index.html"
CSS=SITE+"assets/help.css"
CHECK="ops/integrate-20261230/check-help-forced-colors-disclosure.py"
WF=".github/workflows/website-help-forced-colors-disclosure-20261231.yml"
def git(*args):return sp.check_output(["git",*args])
page=Path(PAGE).read_bytes().decode()
assert page==git("show",BASE+":"+PAGE).decode(), "Help HTML changed"
old=git("show",BASE+":"+CSS).decode()
new=Path(CSS).read_bytes().decode()
patch="\n@media (forced-colors:active){\n  #faq-list summary>.plus::before,#faq-list summary>.plus::after{background:CanvasText}\n}\n"
exact=new==old+patch
assert set(filter(None,git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0"))) <= {CSS,CHECK,WF}
print("HEAD",git("rev-parse","HEAD").decode().strip())
print("EXACT_FORCED_COLOR_GLYPH_SCOPE","PASS" if exact else "NOT_APPLIED")
print("HELP_HTML_ALL_TEXT_LINKS_UNCHANGED PASS")
print("OUTSIDE_STATIC_SPECIALIZED_SCOPE_UNCHANGED PASS")
css_paths=("assets/site.css","assets/help.css","assets/continuity-f2029944f2.css","assets/subpages-0eccb4e5c3.css","assets/mobile-layout-26e2824d1164.css","assets/subpage-layout-2cf0b5ed90bb.css","assets/plan-accessible-f27dd4f6208b.css")
main=re.search(r'<main\b[\s\S]*?</main>',page).group()
assert not re.search(r'<(?:script|form|iframe|img|object|embed|link|video|audio)\b|\s(?:on\w+|src|srcset|action|formaction)\s*=',main,re.I)
main=re.sub(r'href="(?!#)[^"]*"','href="#"',main)
def doc(help_css):
    css="\n".join(help_css if p=="assets/help.css" else Path(SITE+p).read_text() for p in css_paths)
    assert not re.search(r'url\s*\(|@import\b|<script',css,re.I)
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
def evaluate(dt,expression):
    result=dt.call("Runtime.evaluate",{"expression":expression,"awaitPromise":True,"returnByValue":True})
    assert "exceptionDetails" not in result,result
    return result["result"].get("value")
def pixel_grid(dt,png):
    # Decode the actual Chrome screenshot, in the local browser, using an inert PNG blob.
    src=json.dumps(png)
    return evaluate(dt,"""(async()=>{const a=Uint8Array.from(atob("""+src+"""),c=>c.charCodeAt(0)),image=await createImageBitmap(new Blob([a],{type:"image/png"})),c=document.createElement("canvas");
    c.width=image.width;c.height=image.height;const ctx=c.getContext("2d");ctx.drawImage(image,0,0);
    return {w:c.width,h:c.height,pixels:Array.from(ctx.getImageData(0,0,c.width,c.height).data)};
    })()""")
def mark_pixels(data):
    assert (data["w"],data["h"])==(15,15)
    px=data["pixels"]
    def rgb(x,y):return px[(y*15+x)*4:(y*15+x)*4+3]
    bg=rgb(0,0)
    assert rgb(14,0)==bg and rgb(0,14)==bg and rgb(14,14)==bg
    def lum(c):
        v=[n/255 for n in c]
        return sum(a*b for a,b in zip([x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in v],[.2126,.7152,.0722]))
    def marked(x,y):
        a,b=lum(rgb(x,y)),lum(bg)
        return (max(a,b)+.05)/(min(a,b)+.05)>=3
    outside=[0,1,2,3,4,5,10,11,12,13,14]
    horizontal=max(sum(marked(x,y) for x in outside) for y in (6,7,8,9))
    vertical=max(sum(marked(x,y) for y in outside) for x in (6,7,8,9))
    return {"horizontal":horizontal,"vertical":vertical,"background":bg}
rows={}
with tempfile.TemporaryDirectory(prefix="passive-contrast-glyph-") as tmp:
    d=Path(tmp)
    for side,source in (("BASE",old),("CURRENT",new)):
        html=d/(side+".html");html.write_text(doc(source))
        profile=d/side
        cmd=[browser,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps","--hide-scrollbars","--host-resolver-rules=MAP * ~NOTFOUND","--remote-debugging-port=0","--user-data-dir="+str(profile),html.as_uri()]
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
                        matches=[x for x in json.load(resp) if x["type"]=="page" and x["url"]==html.as_uri()]
                    if matches:break
                    time.sleep(.1)
                assert matches
                dt=Devtools(matches[0]["webSocketDebuggerUrl"])
                dt.call("Page.enable")
                for w in (320,1024):
                    dt.call("Emulation.setDeviceMetricsOverride",{"width":w,"height":760,"deviceScaleFactor":1,"mobile":False})
                    for theme in ("light","dark"):
                        for forced in ("none","active"):
                            dt.call("Emulation.setEmulatedMedia",{"media":"screen","features":[{"name":"prefers-color-scheme","value":theme},{"name":"forced-colors","value":forced}]})
                            for opened in (False,True):
                                val=evaluate(dt,"""(async()=>{let d=document.querySelector('#faq-list details'),g=d.querySelector('summary>.plus');d.open="""+str(opened).lower()+""";g.scrollIntoView({block:'center'});await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
                                    let b=g.getBoundingClientRect(),s=getComputedStyle(g,'::before'),a=getComputedStyle(g,'::after');
                                    return {x:Math.floor(b.x+scrollX),y:Math.floor(b.y+scrollY),width:b.width,height:b.height,opened:d.open,forced:matchMedia('(forced-colors:active)').matches,dark:matchMedia('(prefers-color-scheme:dark)').matches,viewport:innerWidth,backgroundBefore:s.backgroundColor,backgroundAfter:a.backgroundColor};
                                })()""")
                                assert val["width"]==val["height"]==15 and val["opened"]==opened and val["forced"]==(forced=="active") and val["dark"]==(theme=="dark") and val["viewport"]==w,val
                                raw=dt.call("Page.captureScreenshot",{"format":"png","captureBeyondViewport":True,"clip":{"x":val["x"],"y":val["y"],"width":15,"height":15,"scale":1}})["data"]
                                pixels=pixel_grid(dt,raw)
                                m=mark_pixels(pixels)
                                key=(side,w,theme,forced,opened)
                                rows[key]=(m,pixels["pixels"])
                                print("GLYPH_PIXELS",side,w,theme,forced,"OPEN" if opened else "CLOSED",json.dumps(m),val["backgroundBefore"],val["backgroundAfter"])
            finally:
                if dt:dt.close()
                proc.terminate()
                proc.wait(timeout=15)
def good(m,opened):return m["horizontal"]>=6 and (m["vertical"]<=2 if opened else m["vertical"]>=6)
score={"BASE":0,"CURRENT":0}
for w in (320,1024):
    for theme in ("light","dark"):
        for opened in (False,True):
            k=(w,theme,"none",opened)
            b,c=rows[("BASE",)+k],rows[("CURRENT",)+k]
            assert good(b[0],opened) and b[1]==c[1], ("Ordinary glyph changed",k,b[0],c[0])
            print("ORDINARY_PIXELS_IDENTICAL",w,theme,"OPEN" if opened else "CLOSED","PASS")
            k=(w,theme,"active",opened)
            for side in score:
                ok=good(rows[(side,)+k][0],opened)
                score[side]+=int(ok)
                print("FORCED_COLORS_GLYPH",side,w,theme,"OPEN" if opened else "CLOSED","PASS" if ok else "FAIL")
print("FORCED_COLORS_BASE",f"{score['BASE']}/8","FORCED_COLORS_CURRENT",f"{score['CURRENT']}/8")
assert score["BASE"]<8 and score["CURRENT"]==8 and exact, "Native disclosure glyph is unreadable in forced colors"
print("PASSIVE_STATIC_HELP_ONLY FORMAL_ACCEPTANCE 0/8")

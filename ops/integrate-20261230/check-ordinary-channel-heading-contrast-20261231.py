"""Real browser contrast proof for a passive comparison-page heading only."""
from html import escape, unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import sys

BASE="3fbad0544363a2353d375478cb245a3e20ea8e04"
PAGE="website/live-snapshot-20261230/channels/index.html"
CHECK="ops/integrate-20261230/check-ordinary-channel-heading-contrast-20261231.py"
WF=".github/workflows/website-channel-heading-contrast-20261231.yml"
def git(*args):
    return subprocess.check_output(["git",*args])
base=git("show",f"{BASE}:{PAGE}").decode("utf-8")
current=Path(PAGE).read_text(encoding="utf-8")
old=".eyebrow{display:inline-block;font-size:12px;letter-spacing:.12em;color:var(--gold);margin-bottom:12px}"
new=".eyebrow{display:inline-block;font-size:12px;letter-spacing:.12em;color:var(--muted);margin-bottom:12px}"
assert base.count(old)==1
exact=current==base.replace(old,new)
allowed={PAGE,CHECK,WF}
changed={x for x in git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0") if x}
assert changed<=allowed
assert git("diff","--exit-code",BASE,"HEAD","--",".",*(":(exclude)"+x for x in sorted(allowed)))==b""
print("HEAD="+git("rev-parse","HEAD").decode().strip())
print("OUTSIDE_CONTRAST_SCOPE_UNCHANGED PASS")
# Exact copy scope plus same visual text, no product page execution.
class Passive(HTMLParser):
    blocked={"script","form","input","button","textarea","select","iframe","audio","video","object","embed","link","img"}
    def __init__(self):
        super().__init__()
        self.style=False
        self.text=[]
    def handle_starttag(self,tag,attrs):
        assert tag not in self.blocked
        assert all(not k.startswith("on") and k not in {"href","src","action","formaction"} for k,v in attrs)
        if tag=="style":self.style=True
    def handle_endtag(self,tag):
        if tag=="style":self.style=False
    def handle_data(self,data):
        if not self.style and data.strip():self.text.append(data)
b=Passive();b.feed(base)
c=Passive();c.feed(current)
assert b.text==c.text
assert not re.search(r"url\s*\(|@import\b",current,re.I)
print("VISIBLE_BUSINESS_TEXT_UNCHANGED PASS")
print("PASSIVE_INPUT_NO_ACTIVE_RESOURCES PASS")
print("EXACT_SINGLE_CSS_COLOR_CHANGE", "PASS" if exact else "FAIL")
binary=next((p for n in ("google-chrome","google-chrome-stable","chromium","chromium-browser") if (p:=shutil.which(n))),None)
if not binary:
    print("BLOCKER no preinstalled Chrome/Chromium")
    sys.exit(3)
print("BROWSER="+subprocess.check_output([binary,"--version"],text=True).strip())
frames="".join(
    f'<iframe title="width{width}" data-width="{width}" sandbox="allow-same-origin" style="display:block;width:{width}px;height:6000px;border:0" srcdoc="{escape(current,quote=True)}"></iframe>'
    for width in (320,1024)
)
measure=r"""
function review(f){
 const d=f.contentDocument,w=f.contentWindow,expected=Number(f.dataset.width);
 const e=d.querySelector('.eyebrow'), p=d.querySelector('.tag.pro');
 if(!e||!p)throw new Error("expected visible page elements absent");
 const parse=s=>{const n=s.match(/[\d.]+/g);return n?{r:+n[0],g:+n[1],b:+n[2],a:n.length>3?+n[3]:1}:null;};
 const lum=c=>[c.r,c.g,c.b].map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
 const rgb=c=>[c.r,c.g,c.b].join(',');
 const es=w.getComputedStyle(e), fg=parse(es.color);
 let bg=null;
 for(let a=e;a;a=a.parentElement){const c=parse(w.getComputedStyle(a).backgroundColor);if(c&&c.a===1){bg=c;break;}}
 if(!bg||!fg)throw new Error("no opaque foreground/background");
 const ratio=(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);
 const root=w.getComputedStyle(d.documentElement), gold=root.getPropertyValue('--gold').trim();
 const g={r:parseInt(gold.slice(1,3),16),g:parseInt(gold.slice(3,5),16),b:parseInt(gold.slice(5,7),16)};
 const border=parse(w.getComputedStyle(p).borderTopColor);
 const r=e.getBoundingClientRect(), viewport=d.documentElement.clientWidth;
 const visible=r.width>0&&r.height>0&&es.display!=="none"&&es.visibility!=="hidden";
 return {expected,width:w.innerWidth,clientWidth:viewport,dark:w.matchMedia('(prefers-color-scheme: dark)').matches,
    headingRgb:rgb(fg),backgroundRgb:rgb(bg),ratio:Number(ratio.toFixed(3)),fontPx:parseFloat(es.fontSize),
    neutral:fg.r===fg.g&&fg.r===fg.b,visible,headingClipping:r.left< -1||r.right>viewport+1,
    proBorderGoldPreserved:!!border&&rgb(border)===rgb(g)};
}
function run(){
 try{document.getElementById('proof').textContent=JSON.stringify([...document.querySelectorAll('iframe')].map(review));}
 catch(e){document.getElementById('proof').textContent=JSON.stringify({error:String(e)});}
}
if(document.readyState==='complete')setTimeout(run,100);
else window.addEventListener('load',()=>setTimeout(run,100));
"""
wrapper='<!doctype html><meta charset="utf-8"><title>Local passive heading contrast check</title><style>body{margin:0}</style>'+frames+'<pre id="proof">PENDING</pre><script>'+measure+'</script>'
all_rows=[]
with tempfile.TemporaryDirectory(prefix="inert-heading-contrast-") as tmp:
    folder=Path(tmp)
    doc=folder/"review.html";doc.write_text(wrapper,encoding="utf-8")
    for theme in ("light","dark"):
        command=[binary,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps","--host-resolver-rules=MAP * ~NOTFOUND","--window-size=1200,900","--virtual-time-budget=3000","--user-data-dir="+str(folder/("profile-"+theme)),"--dump-dom"]
        if theme=="dark":command.append("--force-dark-mode")
        command.append(doc.as_uri())
        r=subprocess.run(command,text=True,capture_output=True,timeout=90)
        print("BROWSER_EXIT",theme,r.returncode)
        m=re.search(r'<pre id="proof">(.*?)</pre>',r.stdout,re.S)
        if r.returncode!=0 or not m or m.group(1)=="PENDING":
            print("BLOCKER no local computed color output",theme)
            sys.exit(3)
        rows=json.loads(unescape(m.group(1)))
        if not isinstance(rows,list) or len(rows)!=2:
            print("BLOCKER invalid layout data",theme,rows)
            sys.exit(3)
        for row in rows:
            row["theme"]=theme
            all_rows.append(row)
passed=0
for r in all_rows:
    print("HEADING_COLOR",json.dumps(r,sort_keys=True))
    ok=(r["dark"]==(r["theme"]=="dark") and r["width"]==r["expected"] and r["visible"] and not r["headingClipping"] and
        r["ratio"]>=4.5 and r["neutral"] and r["proBorderGoldPreserved"] and r["fontPx"]>=12)
    print("HEADING_CONTRAST",r["theme"],r["expected"],"PASS" if ok else "FAIL")
    passed+=ok
print(f"BROWSER_HEADING_CONTRAST {passed}/{len(all_rows)}")
print("Static passive page only. No live website, program feature, connection, account, updater, ACL or deployment tested.")
print("FORMAL_ACCEPTANCE 0/8")
sys.exit(0 if exact and passed==len(all_rows) else 1)

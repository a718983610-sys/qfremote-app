"""Readability review of an inert website comparison page only."""
from html import escape, unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import sys

BASE = "3482fe6d0ff5b8badf9460a6c02513ac01fcef71"
PAGE = "website/live-snapshot-20261230/channels/index.html"
CHECK = "ops/integrate-20261230/check-channel-table-reading-20261231.py"
WF = ".github/workflows/website-table-reading-a11y-20261231.yml"
def git(*args):
    return subprocess.check_output(["git",*args])
base = git("show", f"{BASE}:{PAGE}").decode("utf-8")
source = Path(PAGE).read_text(encoding="utf-8")
allowed = {PAGE,CHECK,WF}
changed = {x for x in git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0") if x}
assert changed <= allowed
assert git("diff","--exit-code",BASE,"HEAD","--",".",*(":(exclude)"+x for x in sorted(allowed))) == b""
print("HEAD=" + git("rev-parse","HEAD").decode().strip())
print("OUTSIDE_TABLE_READING_SCOPE_UNCHANGED PASS")

# Define the precise permitted HTML semantics/CSS changes, not content edits.
expected = base
assert expected.count("<th>") == 9
expected = expected.replace("<th>",'<th scope="col">')
expected,n = re.subn(r'<td class="k">([^<]*)</td>',r'<th scope="row" class="k">\1</th>',expected)
assert n==12
headings = [
    ("三、速度、延迟、帧率与流畅度","channel-speed-comparison"),
    ("四、输入回显","channel-input-comparison"),
    ("五、流量占用","channel-traffic-comparison"),
]
for name,ident in headings:
    old=f"<h2>{name}</h2>\n<table>"
    new=f'<h2 id="{ident}">{name}</h2>\n<table aria-labelledby="{ident}">'
    assert expected.count(old)==1
    expected=expected.replace(old,new)
old_css="td.k{width:22%;color:var(--muted);white-space:nowrap}"
new_css='th[scope="row"].k{width:22%;color:var(--muted);white-space:normal;font-weight:400;background:transparent;overflow-wrap:anywhere}'
assert expected.count(old_css)==1
expected=expected.replace(old_css,new_css)
old_mobile="@media (max-width:720px){.grid{grid-template-columns:1fr}table{font-size:14px}td.k{width:34%}}"
new_mobile='@media (max-width:720px){.grid{grid-template-columns:1fr}table{font-size:14px;table-layout:fixed}th,td{padding:8px 6px;overflow-wrap:anywhere}th[scope="row"].k,th[scope="col"]:first-child{width:34%}}'
assert expected.count(old_mobile)==1
expected=expected.replace(old_mobile,new_mobile)

class PassiveDocument(HTMLParser):
    blocked={"script","form","input","button","textarea","select","iframe","audio","video","object","embed","link","img"}
    def __init__(self):
        super().__init__()
        self.style=False
        self.text_nodes=[]
    def handle_starttag(self,tag,attrs):
        assert tag not in self.blocked,tag
        assert all(not k.startswith("on") and k not in {"src","href","action","formaction"} for k,v in attrs)
        if tag=="style": self.style=True
    def handle_endtag(self,tag):
        if tag=="style": self.style=False
    def handle_data(self,data):
        if not self.style and data.strip(): self.text_nodes.append(data)
before=PassiveDocument();before.feed(base)
after=PassiveDocument();after.feed(source)
assert before.text_nodes==after.text_nodes,"displayed text changed"
assert not re.search(r"url\s*\(|@import\b",source,re.I)
print("VISIBLE_BUSINESS_TEXT_UNCHANGED PASS")
print("PASSIVE_PAGE_NO_ACTIVE_OR_EXTERNAL_RESOURCE PASS")
exact = source==expected
print("EXACT_SEMANTIC_AND_CSS_PATCH", "PASS" if exact else "FAIL")
binary=next((p for name in ("google-chrome","google-chrome-stable","chromium","chromium-browser") if (p:=shutil.which(name))),None)
if not binary:
    print("BLOCKER: no preinstalled Chrome/Chromium; no dependencies downloaded")
    sys.exit(3)
print("BROWSER="+subprocess.check_output([binary,"--version"],text=True).strip())
cases=[("width320",320,1),("width375",375,1),("width768",768,1),("width1024",1024,1),("text200_375",375,2)]
frames="".join(
    f'<iframe title="{label}" data-label="{label}" data-width="{width}" data-scale="{scale}" sandbox="allow-same-origin" style="display:block;width:{width}px;height:6000px;border:0" srcdoc="{escape(source,quote=True)}"></iframe>'
    for label,width,scale in cases
)
measure=r"""
function review(f){
  const d=f.contentDocument,w=f.contentWindow,expected=Number(f.dataset.width),scale=Number(f.dataset.scale);
  if(scale!==1){
    const es=[d.body,...d.body.querySelectorAll('*')], sizes=es.map(e=>parseFloat(w.getComputedStyle(e).fontSize));
    for(let i=0;i<es.length;i++)if(Number.isFinite(sizes[i]))es[i].style.fontSize=(sizes[i]*scale)+'px';
  }
  const viewport=d.documentElement.clientWidth,scroll=Math.max(d.documentElement.scrollWidth,d.body.scrollWidth);
  const tables=[...d.querySelectorAll('table')];
  let col=0,row=0,labelled=0,cellClipping=0,textClipping=0,tableOverflow=0,allCells=0;
  for(const t of tables){
    const tr=t.getBoundingClientRect();
    if(tr.left< -1||tr.right>viewport+1)tableOverflow++;
    col+=t.querySelectorAll('th[scope="col"]').length;
    row+=t.querySelectorAll('th[scope="row"]').length;
    const label=d.getElementById(t.getAttribute('aria-labelledby')||'');
    if(label&&label.tagName==='H2'&&label.textContent.trim()&&label.getBoundingClientRect().height>0)labelled++;
    for(const cell of t.querySelectorAll('th,td')){
      allCells++;
      const bounds=cell.getBoundingClientRect();
      if(bounds.left< -1||bounds.right>viewport+1||cell.scrollWidth>cell.clientWidth+1)cellClipping++;
      const walking=d.createTreeWalker(cell,w.NodeFilter.SHOW_TEXT);
      let n;while(n=walking.nextNode()){
        if(!n.textContent.trim())continue;
        const range=d.createRange();range.selectNodeContents(n);
        for(const r of range.getClientRects()){
          if(r.width>0&&(r.left<bounds.left-1||r.right>bounds.right+1||r.left< -1||r.right>viewport+1))textClipping++;
        }
      }
    }
  }
  return {case:f.dataset.label,expected,innerWidth:w.innerWidth,clientWidth:viewport,
          scrollbarWidth:w.innerWidth-viewport,scrollHeight:d.documentElement.scrollHeight,
          clientHeight:d.documentElement.clientHeight,horizontalOverflow:Math.max(0,scroll-viewport),
          tables:tables.length,colHeaders:col,rowHeaders:row,labelledTables:labelled,allCells,
          tableOverflow,cellClipping,textClipping};
}
function run(){
  try{document.getElementById('proof').textContent=JSON.stringify([...document.querySelectorAll('iframe')].map(review));}
  catch(e){document.getElementById('proof').textContent=JSON.stringify({error:String(e)});}
}
if(document.readyState==='complete')setTimeout(run,100);
else window.addEventListener('load',()=>setTimeout(run,100));
"""
wrapper='<!doctype html><meta charset="utf-8"><title>Inert comparison table review</title><style>body{margin:0}</style>'+frames+'<pre id="proof">PENDING</pre><script>'+measure+'</script>'
with tempfile.TemporaryDirectory(prefix="inert-table-reading-") as tmp:
    folder=Path(tmp)
    doc=folder/"review.html";doc.write_text(wrapper,encoding="utf-8")
    command=[binary,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps","--host-resolver-rules=MAP * ~NOTFOUND","--window-size=1200,900","--virtual-time-budget=3000","--user-data-dir="+str(folder/"profile"),"--dump-dom",doc.as_uri()]
    result=subprocess.run(command,text=True,capture_output=True,timeout=90)
    print("BROWSER_EXIT",result.returncode)
    match=re.search(r'<pre id="proof">(.*?)</pre>',result.stdout,re.S)
    if result.returncode!=0 or not match or match.group(1)=="PENDING":
        print("BLOCKER: local renderer could not provide measured geometry")
        sys.exit(3)
    rows=json.loads(unescape(match.group(1)))
if not isinstance(rows,list):
    print("BLOCKER: DOM measurement failed",rows)
    sys.exit(3)
assert len(rows)==len(cases)
geometry=0
semantic=0
for r in rows:
    print("TABLE_READING",json.dumps(r,sort_keys=True))
    vertical_ok=r["clientWidth"]==r["expected"] or (0<r["scrollbarWidth"]<=24 and r["scrollHeight"]>r["clientHeight"])
    g=r["innerWidth"]==r["expected"] and vertical_ok and r["horizontalOverflow"]<=1 and r["tableOverflow"]==0 and r["cellClipping"]==0 and r["textClipping"]==0 and r["tables"]==3 and r["allCells"]==45
    s=r["colHeaders"]==9 and r["rowHeaders"]==12 and r["labelledTables"]==3
    print("TABLE_GEOMETRY",r["case"],"PASS" if g else "FAIL")
    print("TABLE_SEMANTIC_HEADERS",r["case"],"PASS" if s else "FAIL")
    geometry+=g
    semantic+=s
print(f"BROWSER_TABLE_GEOMETRY {geometry}/{len(rows)}")
print(f"BROWSER_TABLE_SEMANTICS {semantic}/{len(rows)}")
print("Inert browser DOM layout/semantic checks only; no live site, application, connection or control tested.")
print("FORMAL_ACCEPTANCE 0/8")
sys.exit(0 if exact and geometry==len(rows) and semantic==len(rows) else 1)

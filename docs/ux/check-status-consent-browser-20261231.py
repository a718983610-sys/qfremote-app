"""Geometry checks in a local browser for the inert demo only.

The original HTML is loaded as sandboxed srcdoc into the temporary measurement
wrapper; no product page, device, service, remote input, or network data is used.
"""
from html import escape, unescape
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import sys

DEMO = Path(__file__).with_name("status-consent-feedback-demo-20261231.html")
source = DEMO.read_text(encoding="utf-8")
class Passive(HTMLParser):
    forbidden = {"script", "form", "input", "button", "textarea", "select", "iframe", "audio", "video", "object", "embed", "link"}
    def handle_starttag(self, tag, attrs):
        assert tag not in self.forbidden, tag
        for key, value in attrs:
            assert not key.startswith("on") and key not in {"src", "href", "action", "formaction"}, key
passive = Passive()
passive.feed(source)
assert not re.search(r"url\s*\(|@import\b", source, re.I)
print("PASSIVE_INPUT_PRECHECK PASS")
binary = next((p for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser") if (p := shutil.which(name))), None)
if binary is None:
    print("BLOCKER: no preinstalled Chrome/Chromium; no dependencies downloaded")
    sys.exit(3)
print("BROWSER=" + subprocess.check_output([binary, "--version"], text=True).strip())

# 512 CSS pixels is the effective-width proxy for 1024 at 200%, not browser zoom.
cases = [
    ("width320", 320, 1), ("width375", 375, 1),
    ("width768", 768, 1), ("width1024", 1024, 1),
    ("effective512", 512, 1), ("text200_375", 375, 2),
]
frames = "".join(
    f'<iframe title="{label}" data-label="{label}" data-width="{width}" data-scale="{scale}" sandbox="allow-same-origin" style="display:block;width:{width}px;height:5000px;border:0" srcdoc="{escape(source, quote=True)}"></iframe>'
    for label, width, scale in cases
)
measure = r"""
function measure(frame) {
  const d=frame.contentDocument, w=frame.contentWindow;
  const desired=Number(frame.dataset.width), scale=Number(frame.dataset.scale);
  const visible=e=> {
    const r=e.getBoundingClientRect(), s=w.getComputedStyle(e);
    return r.width>0 && r.height>0 && s.visibility!=="hidden" && s.display!=="none";
  };
  if(scale!==1){
    const elements=[d.body,...d.body.querySelectorAll('*')];
    const sizes=elements.map(e=>Number.parseFloat(w.getComputedStyle(e).fontSize));
    for(let i=0;i<elements.length;i++) if(Number.isFinite(sizes[i])) elements[i].style.fontSize=(sizes[i]*scale)+'px';
  }
  // Reading layout here forces the isolated document to finish layout.
  const width=d.documentElement.clientWidth, scroll=Math.max(d.documentElement.scrollWidth,d.body.scrollWidth);
  const states=[...d.querySelectorAll('[data-state]')];
  const stateLabels=states.filter(e=>{const h=e.querySelector('h3');return h&&h.textContent.trim()&&visible(h);}).length;
  const main=d.querySelector('main'), label=main&&d.getElementById(main.getAttribute('aria-labelledby'));
  const headingOK=!!(main&&label&&visible(label)&&d.querySelectorAll('h1').length===1&&states.every(e=>e.querySelector('.state-mark')?.getAttribute('aria-hidden')==='true'));
  const overlaps=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>3&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>3;
  const scopeSelector='.state,.preview,.help,.receipt,.panel,.screen,.mock,.permission,.section-head,.top';
  const textRects=[];
  let clipping=0, minFont=Infinity, minContrast=Infinity, contrastChecked=0;
  const rgb=s=>{const n=s.match(/[\d.]+/g);return n?{r:+n[0],g:+n[1],b:+n[2],a:n.length>3?+n[3]:1}:null;};
  const lum=c=>[c.r,c.g,c.b].map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4).reduce((v,x,i)=>v+x*[0.2126,0.7152,0.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  const walk=d.createTreeWalker(d.body,w.NodeFilter.SHOW_TEXT);
  let n;
  while(n=walk.nextNode()){
    if(!n.textContent.trim())continue;
    const e=n.parentElement;
    if(!e || !visible(e) || e.closest('[aria-hidden="true"]'))continue;
    const s=w.getComputedStyle(e), fg=rgb(s.color);
    minFont=Math.min(minFont,Number.parseFloat(s.fontSize));
    let bg=null;
    for(let a=e;a;a=a.parentElement){const c=rgb(w.getComputedStyle(a).backgroundColor);if(c&&c.a===1){bg=c;break;}}
    if(fg&&bg){contrastChecked++;minContrast=Math.min(minContrast,contrast(fg,bg));}
    const range=d.createRange();range.selectNodeContents(n);
    const scope=e.closest(scopeSelector), box=scope&&scope.getBoundingClientRect();
    for(const r of range.getClientRects()){
      if(r.width<.1||r.height<.1)continue;
      if(r.left< -1||r.right>width+1||(box&&(r.left<box.left-1||r.right>box.right+1)))clipping++;
      textRects.push({r,node:n});
    }
  }
  let textOverlap=0;
  for(let i=0;i<textRects.length;i++)for(let j=i+1;j<textRects.length;j++)
    if(textRects[i].node!==textRects[j].node&&overlaps(textRects[i].r,textRects[j].r))textOverlap++;
  let cardOverlap=0;
  for(const list of ['.cards .state','.previews .preview','.help-grid .help']){
    const rects=[...d.querySelectorAll(list)].map(e=>e.getBoundingClientRect());
    for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++)if(overlaps(rects[i],rects[j]))cardOverlap++;
  }
  return {case:frame.dataset.label,desired,innerWidth:w.innerWidth,clientWidth:width,scrollWidth:scroll,scale,
    horizontalOverflow:Math.max(0,scroll-width),verticalScrollbarWidth:w.innerWidth-width,scrollHeight:d.documentElement.scrollHeight,clientHeight:d.documentElement.clientHeight,textClipping:clipping,textOverlap,cardOverlap,
    stateLabels,headingOK,contrastChecked,minContrast:Number(minContrast.toFixed(2)),minFontPx:minFont};
}
function run(){
  try{
    const results=[...document.querySelectorAll('iframe')].map(measure);
    document.getElementById('evidence').textContent=JSON.stringify(results);
  }catch(e){document.getElementById('evidence').textContent=JSON.stringify({error:String(e)});}
}
if(document.readyState==='complete')setTimeout(run,100);
else window.addEventListener('load',()=>setTimeout(run,100));
"""
wrapper = '<!doctype html><meta charset="utf-8"><title>Local inert demo geometry test</title><style>body{margin:0}</style>' + frames + '<pre id="evidence">PENDING</pre><script>' + measure + '</script>'
with tempfile.TemporaryDirectory(prefix="ux-inert-review-") as tmp:
    folder = Path(tmp)
    test = folder / "local-review.html"
    test.write_text(wrapper, encoding="utf-8")
    command = [binary,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check",
               "--disable-background-networking","--disable-component-update","--disable-sync",
               "--disable-default-apps","--host-resolver-rules=MAP * ~NOTFOUND",
               "--window-size=1200,900","--virtual-time-budget=3000",
               "--user-data-dir="+str(folder/"profile"),"--dump-dom",test.as_uri()]
    result = subprocess.run(command, text=True, capture_output=True, timeout=90)
    print("BROWSER_EXIT", result.returncode)
    match = re.search(r'<pre id="evidence">(.*?)</pre>', result.stdout, re.S)
    if result.returncode != 0 or not match or match.group(1) == "PENDING":
        print("BLOCKER: isolated renderer did not produce computed geometry; stdout bytes",len(result.stdout))
        sys.exit(3)
    rows = json.loads(unescape(match.group(1)))
if not isinstance(rows, list):
    print("BLOCKER: DOM measurement failed", rows)
    sys.exit(3)
assert len(rows) == len(cases)
passes=0
for row in rows:
    print("BROWSER_GEOMETRY",json.dumps(row,ensure_ascii=True,sort_keys=True))
    # A classic vertical scrollbar reduces the layout width without causing horizontal overflow.
    # Accept it only when the document genuinely requires vertical scrolling.
    vertical_ok = (row["clientWidth"] == row["desired"] or
                   (0 < row["verticalScrollbarWidth"] <= 24 and row["scrollHeight"] > row["clientHeight"]))
    ok = (row["innerWidth"]==row["desired"] and vertical_ok and
          row["horizontalOverflow"]<=1 and row["textClipping"]==0 and row["textOverlap"]==0 and
          row["cardOverlap"]==0 and row["stateLabels"]==6 and row["headingOK"] and
          row["contrastChecked"]>0 and row["minContrast"]>=4.5 and row["minFontPx"]>=12)
    print("GEOMETRY_RESULT",row["case"],"PASS" if ok else "FAIL")
    passes+=ok
print(f"BROWSER_GEOMETRY_CASES {passes}/{len(rows)}")
print("512 CSS-pixel effective-width proxy is not actual browser zoom; text200_375 is actual computed-font-size stress.")
print("DOM geometry and semantic/contrast checks only, not full screen-reader or usability acceptance.")
print("FORMAL_ACCEPTANCE 0/8")
sys.exit(0 if passes==len(rows) else 1)

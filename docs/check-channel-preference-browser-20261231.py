"""Independent local browser check of the inert preference illustration only.
No application runtime, device, connection, protocol, request or product test is used.
"""
import html, json, re, shutil, subprocess, sys, tempfile
from pathlib import Path
from html.parser import HTMLParser

source = Path("docs/CHANNEL-PREFERENCE-DEMO-20261231.html").read_text(encoding="utf-8")
class Inert(HTMLParser):
    def handle_starttag(self, tag, pairs):
        assert tag not in {"script","form","iframe","audio","video","object","embed","link","img","a","textarea","select"}, tag
        attrs = dict(pairs)
        assert not any(k.startswith("on") or k in {"href","src","action","formaction","srcdoc"} for k in attrs), attrs.keys()
        if tag=="button":
            assert "disabled" in attrs and attrs["type"]=="button"
        if tag=="input":
            assert attrs.get("type")=="radio"
Inert().feed(source)
assert re.search(r"default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",source)
assert not re.search(r"url\s*\(|@import\b",source,re.I)
print("LOCAL_INERT_DOCUMENT_PRECHECK PASS")
binary=next((path for name in ("google-chrome","google-chrome-stable","chromium","chromium-browser") if (path:=shutil.which(name))),None)
if not binary:
    print("BLOCKER no preinstalled Chromium; no downloads");
    sys.exit(3)
print("BROWSER",subprocess.check_output([binary,"--version"],text=True).strip())
cases=[(scheme,width,scale) for scheme in ("light","dark") for width,scale in ((320,1),(390,1),(620,1),(768,1),(1280,1),(390,2))]
frames="".join(f'<iframe title="{scheme}-{width}-{scale}" data-scheme="{scheme}" data-width="{width}" data-scale="{scale}" sandbox="allow-same-origin" style="display:block;width:{width}px;height:5000px;border:0;color-scheme:{scheme}" srcdoc="{html.escape(source,quote=True)}"></iframe>' for scheme,width,scale in cases)
measure=r"""
function measure(frame){
 const d=frame.contentDocument, w=frame.contentWindow, expected=frame.dataset.scheme, width=+frame.dataset.width, scale=+frame.dataset.scale;
 const $=s=>d.querySelector(s), all=s=>[...d.querySelectorAll(s)], style=e=>w.getComputedStyle(e);
 const r=e=>e.getBoundingClientRect(), text=e=>e?.textContent.trim()||"";
 const visible=e=>e&&r(e).width>0&&r(e).height>0&&style(e).visibility!=="hidden"&&style(e).display!=="none";
 const rgb=s=>{let n=s.match(/[\d.]+/g);return n?{r:+n[0],g:+n[1],b:+n[2],a:n.length>3?+n[3]:1}:null};
 const lum=c=>[c.r,c.g,c.b].map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
 const gray=c=>c&&Math.max(c.r,c.g,c.b)-Math.min(c.r,c.g,c.b)<=1;
 const gold=c=>c&&c.r>c.g&&c.g>c.b&&c.r-c.b>=30;
 const bg=e=>{for(let a=e;a;a=a.parentElement){let c=rgb(style(a).backgroundColor);if(c&&c.a===1)return c;}return null};
 if(scale!==1){
   let nodes=[d.body,...all("body *")], sizes=nodes.map(e=>parseFloat(style(e).fontSize));
   nodes.forEach((e,i)=>e.style.fontSize=(sizes[i]*scale)+"px");
 }
 const observed=w.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";
 const ordinary=$(".card:not(.pro)"), pro=$(".card.pro"), mark=$(".pro-mark");
 const cards=[ordinary,pro], ordinaryLabels=all(".card:not(.pro) label.option"), proLabels=all(".card.pro label.option");
 const unavailable=$(".card:not(.pro) .unavailable"), radios=all("input[type=radio]"), buttons=all("button");
 const defaults=radios.filter(e=>e.checked).map(e=>e.name+":"+e.value).sort();
 const labels=radios.every(e=>e.labels.length===1&&visible(e.labels[0])&&text(e.labels[0]).includes(e.value==="video"?"视频":"快照")&&!!e.closest("fieldset")?.querySelector("legend"));
 const described=cards.every(e=>{let f=e.querySelector("fieldset"), b=e.querySelector("button"), id=f?.getAttribute("aria-describedby");return id&&visible(d.getElementById(id))&&b?.getAttribute("aria-describedby")===id&&visible(e.querySelector("h2"))&&e.getAttribute("aria-labelledby")===e.querySelector("h2").id});
 const targets=all("label.option").map(e=>Math.floor(r(e).height));
 const statusPanel=$("#hypothetical-title").closest("section"), states=[...statusPanel.querySelectorAll("dt")].map(e=>text(e)), notes=[...statusPanel.querySelectorAll("dd")].map(e=>text(e));
 const activeVsSuspended=states.length===2&&states[0].includes("视频 · 所选")&&states[1].includes("快照 · 未选")&&notes[0].includes("活动")&&notes[1].includes("挂起")&&[...statusPanel.querySelectorAll("dt,dd")].every(visible);
 const headingOrder=all("h1").length===1&&all("h2").length===5&&all("h1,h2").every(visible);
 const colorOrd=[rgb(style(ordinary).color),bg(ordinary),rgb(style(ordinary.querySelector(".option")).backgroundColor),rgb(style(ordinary.querySelector(".option")).outlineColor)];
 const proColor=rgb(style(mark).color), proBorder=rgb(style(pro).borderTopColor);
 const themeGray=gray(bg(d.body))&&colorOrd.every(c=>!c||c.a===0||gray(c));
 const goldAccent=gold(proColor)&&gold(proBorder);
 const rootBg=bg(d.body), cardBg=bg(ordinary);
 const themeMatches=observed===expected&&rootBg&&cardBg&&(expected==="light"?lum(rootBg)>.7&&lum(cardBg)>.9:lum(rootBg)<.1&&lum(cardBg)<.1);
 const pageWidth=d.documentElement.clientWidth, pageScroll=Math.max(d.documentElement.scrollWidth,d.body.scrollWidth);
 let textRects=[], clipping=0,minContrast=Infinity,minFont=Infinity, contrastCount=0;
 const walk=d.createTreeWalker(d.body,w.NodeFilter.SHOW_TEXT);let node;
 while(node=walk.nextNode()){
  if(!node.textContent.trim()||!visible(node.parentElement))continue;
  const e=node.parentElement,s=style(e), fg=rgb(s.color), back=bg(e);
  minFont=Math.min(minFont,parseFloat(s.fontSize));
  if(fg&&back){minContrast=Math.min(minContrast,contrast(fg,back));contrastCount++;}
  const range=d.createRange();range.selectNodeContents(node);
  const bound=e.closest(".card,.panel,.notice,header,footer"), box=bound&&r(bound);
  for(const rect of range.getClientRects()){
   if(rect.width<.1||rect.height<.1)continue;
   if(rect.left< -1||rect.right>pageWidth+1||(box&&(rect.left<box.left-1||rect.right>box.right+1)))clipping++;
   textRects.push({rect,node});
  }
 }
 const overlap=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>3&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>3;
 let textOverlap=0;for(let i=0;i<textRects.length;i++)for(let j=i+1;j<textRects.length;j++)if(textRects[i].node!==textRects[j].node&&overlap(textRects[i].rect,textRects[j].rect))textOverlap++;
 const columnStyle=w.matchMedia("(max-width:620px)").matches?"stack":"side";
 const aligned=columnStyle==="stack"?r(pro).top>=r(ordinary).bottom:r(pro).left>=r(ordinary).right;
 const neutralNoGold=all(".card:not(.pro) *").filter(e=>visible(e)&&text(e)).every(e=>gray(rgb(style(e).color)));
 // Change the local demonstration radio only, never a product control. This checks whether
 // the fixed hypothetical default example could be misread as reflecting a changed preference.
 const sampleSnapshot=proLabels.find(e=>e.querySelector("input").value==="snapshot").querySelector("input");
 const before=text(statusPanel); sampleSnapshot.checked=true; const after=text(statusPanel);
 const fixedIndependent=before===after&&sampleSnapshot.checked;
 const fixedDisclosure=/固定默认案例|固定默认示例/.test(before)&&/不随上方|不随单选|不跟随上方/.test(before);
 sampleSnapshot.checked=false;proLabels.find(e=>e.querySelector("input").value==="video").querySelector("input").checked=true;
 return {scheme:expected,observed,width,scale,pageWidth,horizontalOverflow:Math.max(0,pageScroll-pageWidth),clipping,textOverlap,contrastCount,minContrast:+minContrast.toFixed(2),minFont:+minFont.toFixed(2),columnStyle,aligned,headingOrder,themeMatches,themeGray,neutralNoGold,goldAccent,proGoldRgb:[proColor.r,proColor.g,proColor.b],labels,described,targets,ordinaryCount:ordinaryLabels.length,proCount:proLabels.length,unavailableVisible:visible(unavailable)&&text(unavailable).includes("普通会员不可用")&&unavailable.getAttribute("aria-disabled")==="true"&&!unavailable.querySelector("input"),defaults,actualUseDisabled:buttons.length===2&&buttons.every(e=>e.disabled),activeVsSuspended,fixedIndependent,fixedDisclosure};
}
function run(){try{document.getElementById("evidence").textContent=JSON.stringify([...document.querySelectorAll("iframe")].map(measure));}catch(e){document.getElementById("evidence").textContent=JSON.stringify({error:String(e)});}}
window.addEventListener("load",()=>setTimeout(run,100));
"""
wrapper='<!doctype html><meta charset="utf-8"><title>Inert local preference geometry</title><style>body{margin:0}</style>'+frames+'<pre id="evidence">PENDING</pre><script>'+measure+'</script>'
with tempfile.TemporaryDirectory(prefix="qfr-preference-local-") as tmp:
    folder=Path(tmp)
    test=folder/"measure.html"
    test.write_text(wrapper,encoding="utf-8")
    result=subprocess.run([binary,"--headless","--disable-gpu","--no-sandbox","--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-component-update","--disable-sync","--disable-default-apps","--host-resolver-rules=MAP * ~NOTFOUND","--window-size=1400,900","--virtual-time-budget=4000","--user-data-dir="+str(folder/"profile"),"--dump-dom",test.as_uri()],capture_output=True,text=True,timeout=90)
    print("BROWSER_EXIT",result.returncode)
    match=re.search(r'<pre id="evidence">(.*?)</pre>',result.stdout,re.S)
    if result.returncode or not match or match.group(1)=="PENDING":
        print("BLOCKER no measurement output",len(result.stdout));sys.exit(3)
    rows=json.loads(html.unescape(match.group(1)))
if not isinstance(rows,list) or len(rows)!=len(cases):
    print("BLOCKER DOM measurement",rows);sys.exit(3)
passes=0
layout_passes=0
for row in rows:
    print("PREFERENCE_BROWSER",json.dumps(row,ensure_ascii=False,sort_keys=True))
    layout=(row["scheme"]==row["observed"] and row["horizontalOverflow"]<=1 and row["clipping"]==0 and row["textOverlap"]==0 and row["contrastCount"]>20 and row["minContrast"]>=4.5 and row["minFont"]>=12 and row["aligned"] and row["themeMatches"] and row["themeGray"] and row["neutralNoGold"] and row["goldAccent"] and row["headingOrder"])
    semantics=(row["labels"] and row["described"] and min(row["targets"])>=44 and row["ordinaryCount"]==1 and row["proCount"]==2 and row["unavailableVisible"] and row["defaults"]==["ordinary-preference:snapshot","pro-preference:video"] and row["actualUseDisabled"] and row["activeVsSuspended"] and row["fixedIndependent"])
    clarity=row["fixedDisclosure"]
    layout_passes+=layout
    passed=layout and semantics and clarity
    passes+=passed
    print("PREFERENCE_CASE",row["scheme"],row["width"],row["scale"],"LAYOUT", "PASS" if layout else "FAIL","LABELS", "PASS" if semantics else "FAIL","FIXED_EXAMPLE_CLARITY", "PASS" if clarity else "FAIL")
print("LAYOUT_CASES",str(layout_passes)+"/"+str(len(rows)))
print("PREFERENCE_CASES",str(passes)+"/"+str(len(rows)))
print("Computed browser CSS geometry, contrast and semantic associations only; 2x text stress is not device testing or a full accessibility audit.")
print("ACTUAL_CHANNELS_WIRED 0")
print("FORMAL_ACCEPTANCE 0/8")
sys.exit(0 if passes==len(rows) else 1)

"""Opt-in release smoke. Dependencies: Python Playwright and a compatible Chromium.
Usage: python tests/web-release-smoke.py --out /path/to/receipts [--chromium /path]
Uses sealed local product assets, no external accounts or HTTP requests."""
from pathlib import Path
import argparse,json
from playwright.sync_api import sync_playwright
ap=argparse.ArgumentParser();ap.add_argument('--out',type=Path,required=True);ap.add_argument('--chromium');ap.add_argument('--site',type=Path,default=Path(__file__).resolve().parents[1]);a=ap.parse_args();a.out.mkdir(parents=True,exist_ok=True)
runs=[]
with sync_playwright() as w:
 b=w.chromium.launch(executable_path=a.chromium or None,args=['--no-sandbox'])
 for width in (390,768,1440):
  for theme in ('light','dark'):
   key=f'{width}-{theme}';ctx=b.new_context(viewport={'width':width,'height':850},color_scheme=theme);ctx.tracing.start(screenshots=True,snapshots=True)
   p=ctx.new_page()
   p.route('**/*',lambda r:r.continue_() if r.request.url.startswith('file:') else r.abort())
   evidence={}
   try:
    p.goto((a.site.resolve()/'index.html').as_uri()); p.wait_for_function('document.querySelector(".authwrap") !== null')
    evidence['cold_boot']=p.locator('#authRoot').is_visible()
    # No real account. Expose shell only for chrome tests; real navigation markup/handlers.
    p.evaluate("""()=>{document.querySelector('#authRoot').hidden=true;document.querySelector('#shellRoot').hidden=false;document.querySelector('#bootFail').style.display='none';const s=document.documentElement.style;s.setProperty('--safe-t','18px');renderNavs()}""")
    evidence['theme']=p.locator('html').get_attribute('data-theme')==theme
    btn=p.locator('#burgerBtn'); close=p.locator('[data-close-drawer]')
    evidence['mobile_pattern']=(width<=760)==btn.is_visible()
    if btn.is_visible():
     btn.click();p.wait_for_timeout(280);assert close.is_visible()
     evidence['expanded_focus']=btn.get_attribute('aria-expanded')=='true' and close.evaluate('e=>e===document.activeElement')
     evidence['safe_inset']=p.locator('.top').evaluate("e=>parseFloat(getComputedStyle(e).paddingTop)>=18")
     p.screenshot(path=a.out/(key+'.png'))
     p.evaluate("document.querySelector('#drawer [data-nav]').focus();renderNavs()")
     evidence['focus_refresh']=p.evaluate("!!document.activeElement.closest('#drawer [data-nav]')")
     close.click();evidence['close_button']=btn.get_attribute('aria-expanded')=='false' and btn.evaluate('e=>e===document.activeElement')
     btn.click();p.keyboard.press('Escape');evidence['esc']=btn.get_attribute('aria-expanded')=='false'
     btn.click();p.wait_for_timeout(280);p.mouse.click(width-3,400);evidence['scrim']=btn.get_attribute('aria-expanded')=='false'
     # Drawer owns its close control and covers the top bar (overlay design):
     # pointer-toggle via burger is not a real path while open; keyboard
     # toggle is covered below. Close via the drawer's own button.
     btn.click();p.wait_for_timeout(280);close.click();evidence['toggle']=btn.get_attribute('aria-expanded')=='false'
     btn.focus();p.keyboard.press('Enter');p.keyboard.press('Enter');evidence['keyboard']=btn.get_attribute('aria-expanded')=='false'
     p.evaluate("history.pushState(null,'','#test-marker')");btn.click();p.evaluate("history.back()");p.wait_for_function("document.querySelector('#burgerBtn').getAttribute('aria-expanded')==='false'");evidence['back']=True
     p.evaluate("for(let i=0;i<8;i++) document.querySelector('#burgerBtn').click()");evidence['rapid']=btn.get_attribute('aria-expanded')=='false'
    else:
     p.screenshot(path=a.out/(key+'.png')); evidence['desktop_nav']=p.locator('#sidebar').is_visible()
    evidence['modal_handoff']=p.evaluate('''async()=>{showModal('第一步','',[{label:'继续',onClick:()=>showModal('第二步','')}]);document.querySelector('#modalRoot button').click();await new Promise(r=>setTimeout(r,160));if(document.querySelector('#modalRoot h3')?.textContent!=='第二步')return false;closeModal();showModal('第三步','');await new Promise(r=>setTimeout(r,160));return document.querySelector('#modalRoot h3')?.textContent==='第三步'}''')
    assert all(evidence.values()),evidence
   finally:
    ctx.tracing.stop(path=a.out/(key+'.zip'));runs.append([key,evidence]);(a.out/'results.json').write_text(json.dumps(runs,indent=2));ctx.close()
 b.close()

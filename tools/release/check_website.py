"""Read-only required first-party page and screenshot-reference check."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit,unquote
class Page(HTMLParser):
    def __init__(self): super().__init__(); self.images=[];self.h1=0
    def handle_starttag(self,tag,attrs):
        if tag=='h1': self.h1+=1
        if tag=='img': self.images.append(dict(attrs).get('src',''))
base=Path(__file__).resolve().parents[2]/'website/official'
seen=set()
for route in ('','download','features','help','pricing','changelog'):
    p=base/route/'index.html'; parsed=Page();parsed.feed(p.read_text())
    if not parsed.h1: raise ValueError(f'missing heading: {p}')
    for raw in parsed.images:
        u=urlsplit(raw)
        if u.scheme or u.netloc: continue
        path=(base/unquote(u.path).lstrip('/') if u.path.startswith('/') else p.parent/unquote(u.path)).resolve()
        if not path.is_relative_to(base) or not path.is_file() or path.stat().st_size==0: raise ValueError(f'{route}: missing {raw}')
        seen.add(path)
if not seen: raise ValueError('no local displayed images verified')
print('6 website pages and',len(seen),'unique referenced image files verified; not visual QA')

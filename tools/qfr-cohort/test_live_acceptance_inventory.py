"""Check the photo-taking ledger covers every published placeholder exactly once."""
from html.parser import HTMLParser
from pathlib import Path
import re
import unittest

ROOT=Path(__file__).resolve().parents[2]

class Figures(HTMLParser):
    def __init__(self):
        super().__init__()
        self.slots=[]
    def handle_starttag(self,tag,attrs):
        if tag=='figure' and 'data-slot' in dict(attrs):
            self.slots.append(dict(attrs)['data-slot'])

class LiveAcceptanceInventory(unittest.TestCase):
    def test_checklist_has_17_actual_website_slots_and_two_apple_evidence_slots(self):
        figures=Figures()
        for name in ('index.html','features/index.html','download/index.html','3.0/index.html'):
            figures.feed((ROOT/'website/official'/name).read_text())
        self.assertEqual(len(figures.slots),17)
        checklist=(ROOT/'docs/qa/qfr-3-live-acceptance.zh-Hans.md').read_text()
        slots=re.findall(r'^\| ([HFTDA]-\d\d) \|',checklist,re.M)
        self.assertEqual(len(slots),19)
        self.assertCountEqual(slots,figures.slots+['A-01','A-02'])
    def test_ten_help_cards_and_no_implied_api_or_release_success(self):
        checklist=(ROOT/'docs/qa/qfr-3-live-acceptance.zh-Hans.md').read_text()
        help_items=checklist.split('### 帮助中心十条自检',1)[1].split('## 2.',1)[0]
        self.assertEqual(re.findall(r'^(\d+)\. ',help_items,re.M),list(map(str,range(1,11))))
        self.assertIn('任何环节半开即阻塞',checklist)
        self.assertIn('仍要运行',checklist)

    def test_u02_does_not_require_a_native_install_on_web_or_invent_an_apple_baseline(self):
        checklist=(ROOT/'docs/qa/qfr-3-live-acceptance.zh-Hans.md').read_text()
        rows=re.findall(r'^\| (U\d\d) ',checklist,re.M)
        self.assertEqual(rows,[f'U{i:02d}' for i in range(1,11)])
        parts=checklist.split('### U02 按平台分别判定',1)
        self.assertEqual(len(parts),2)
        note=parts[1].split('### 四端自检',1)[0]
        self.assertRegex(note,r'Windows、Android.*2\.4\.4.*升级.*回滚')
        self.assertRegex(note,r'网页.*不要求安装器.*部署版本')
        self.assertRegex(note,r'iPhone 和 iPad.*没有公开 2\.4\.4.*不得记为升级验通')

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

    def test_feedback_has_a_closed_to_delivered_path_without_releasing_the_form(self):
        checklist=(ROOT/'docs/qa/qfr-3-live-acceptance.zh-Hans.md').read_text()
        section=checklist.split('### U08 反馈到信取证',1)
        self.assertEqual(len(section),2)
        note=section[1].split('### 四端自检',1)[0]
        self.assertRegex(note,r'保持公开表单关闭.*授权的验收入口')
        self.assertRegex(note,r'RECEIVED.*DELIVERED')
        self.assertRegex(note,r'同一提交编号.*不重新提交')
        self.assertRegex(note,r'实际收件箱.*消息标识.*送达回执')
        self.assertRegex(note,r'仅脱敏.*不记录.*邮件正文')
        self.assertRegex(note,r'缺.*证据.*保持关闭')

    def test_release_order_requires_upgrade_uninstall_and_rollback(self):
        checklist=(ROOT/'docs/qa/qfr-3-live-acceptance.zh-Hans.md').read_text()
        order=checklist.split('## 4. 发布顺序',1)[1]
        self.assertRegex(order,r'装、升、卸、回滚.*→.*反馈实到信')

    def test_field_sheet_starts_with_all_real_device_steps_unrun(self):
        import csv
        from itertools import product
        sheet=ROOT/'docs/qa/qfr-3-field-evidence-template.csv'
        self.assertTrue(sheet.is_file(), 'ordinary-user field evidence needs a blank per-platform sheet')
        with sheet.open(encoding='utf-8', newline='') as f:
            rows=list(csv.DictReader(f))
        self.assertEqual([(r['platform'],r['step']) for r in rows],[
            (p,f'U{i:02d}') for p,i in product(('windows','android','web','iphone','ipad'),range(1,11))
        ])
        for row in rows:
            self.assertEqual(row['status'],'not_run')
            self.assertTrue(all(not value for key,value in row.items() if key not in {'platform','step','status'}))

    def test_photo_register_maps_live_slots_without_marking_missing_images_verified(self):
        import csv
        from collections import Counter
        file = ROOT/'docs/qa/qfr-3-photo-evidence-template.csv'
        self.assertTrue(file.is_file(), 'photo reviewers need a blank provenance register')
        with file.open(encoding='utf-8', newline='') as stream:
            rows = list(csv.DictReader(stream))
        expected = {}
        for page in ('index.html', 'download/index.html', 'features/index.html', '3.0/index.html'):
            parser = Figures()
            parser.feed((ROOT/'website/official'/page).read_text(encoding='utf-8'))
            expected.update({slot: page for slot in parser.slots})
        self.assertEqual(Counter(r['slot'] for r in rows), Counter([*expected, 'A-01', 'A-02']))
        self.assertEqual({r['slot']: r['public_page'] for r in rows if r['public_page']}, expected)
        self.assertEqual([(r['platform_hint'], r['orientation_hint']) for r in rows[-2:]],
                         [('iphone','portrait'),('ipad','landscape')])
        for row in rows:
            self.assertEqual(row['status'], 'not_captured')
            self.assertTrue(all(not row[key] for key in ('build_ref','original_sha256','reviewer','evidence_ref')))

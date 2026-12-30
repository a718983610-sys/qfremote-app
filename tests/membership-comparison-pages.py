"""Read-only contract checks for the three membership information surfaces.
Run: python3 tests/membership-comparison-pages.py
No service, account, network, checkout, or payment provider is used.
"""
from html.parser import HTMLParser
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
WEB = (ROOT / "server/webapp/index.html").read_text(encoding="utf-8")
WIN = (ROOT / "windows/about.html").read_text(encoding="utf-8")
ANDROID = (ROOT / "android-app/lib/ui/me_page.dart").read_text(encoding="utf-8")
ANDROID_MODAL = (ROOT / "android-app/lib/ui/reduced_motion.dart").read_text(encoding="utf-8")
TITLE = "普通与 Pro 权益对比"


class Disclosure(HTMLParser):
    def __init__(self):
        super().__init__()
        self.inside = False
        self.count = 0
        self.tags = []
        self.sections = []
        self.summary = ""
        self.label = self.body = self.current = None

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        # Windows uses the same CSS class on the separate invitation entry.
        if tag == "details" and values.get("class") == "membership-info" and values.get("id") != "inviteActivity":
            self.count += 1
            self.inside = True
        if self.inside:
            self.tags.append((tag, values))
            if tag != 'span':
                self.current = tag
            if tag == "dt":
                self.label = ""
            if tag == "dd":
                self.body = ""

    def handle_data(self, data):
        if not self.inside:
            return
        if self.current == "summary":
            self.summary += data
        elif self.current == "dt":
            self.label += data
        elif self.current == "dd":
            self.body += data

    def handle_endtag(self, tag):
        if not self.inside:
            return
        if tag == "span":
            return
        if tag == "dd":
            self.sections.append((self.label, self.body))
        if tag == "details":
            self.inside = False
        self.current = None


def html_sections(source):
    parsed = Disclosure()
    parsed.feed(source)
    return parsed


class Pages(unittest.TestCase):
    def setUp(self):
        self.web, self.win = map(html_sections, (WEB, WIN))
        self.entry = ANDROID.split("_section('会员权益'),", 1)[1].split("_section('账号'),", 1)[0]
        self.sheet = self.dart_block(ANDROID, "  void _showComparison() {", "  }")
        self.modal = self.dart_block(ANDROID_MODAL, "Future<T?> showQfBottomSheet<T>({", "}")
        self.text = "".join(body for _, body in self.web.sections)

    def dart_block(self, source, opening, closing):
        match = re.search(r"^" + re.escape(opening) + r".*?^" + re.escape(closing) + r"$",
                          source, re.MULTILINE | re.DOTALL)
        self.assertIsNotNone(match, opening)
        return match.group()

    def test_three_surfaces_match(self):
        for view in (self.web, self.win):
            self.assertEqual(view.count, 1)
            self.assertEqual(view.summary, TITLE)
            self.assertEqual([k for k, _ in view.sections], ["普通会员", "Pro 会员", "积分与有效期", "计费与查询"])
        self.assertEqual(self.web.sections, self.win.sections)
        entries = re.search(r"const entries = \[(.*?)\];", self.sheet, re.DOTALL)
        self.assertIsNotNone(entries)
        self.assertRegex(entries.group(1), r"\A(?:\s*'[^'\n]+'\s*,){4}\s*\Z")
        self.assertEqual(re.findall(r"^\s*'([^']+)',\s*$", entries.group(1), re.MULTILINE),
                         [k + "：" + body for k, body in self.web.sections])
        self.assertRegex(self.entry, r"(?s)title: '" + TITLE + r"',(?:(?!_rowCard).)*?onTap: _showComparison,")
        for binding in ("itemCount: entries.length", "final entry = entries[index]",
                        "final split = entry.indexOf('：') + 1", "SelectableText.rich(", "text: entry.substring(0, split)", "TextSpan(text: entry.substring(split))"):
            self.assertIn(binding, self.sheet)

    def test_read_only(self):
        for tag, attrs in self.web.tags + self.win.tags:
            if tag == "span":
                self.assertEqual(attrs, {"class": "qf-pro-type"})
                continue
            self.assertIn(tag, {"details", "summary", "dl", "dt", "dd"})
            self.assertEqual(attrs, {"class": "membership-info"} if tag == "details" else {})
        self.assertIn("showQfBottomSheet<void>", self.sheet)
        self.assertIn("showCloseButton: true", self.sheet)
        self.assertIn("showModalBottomSheet<T>", self.modal)
        self.assertIn("useSafeArea: true", self.modal)
        self.assertIn("child: SafeArea(", self.modal)
        self.assertIn("ListView.separated", self.sheet)
        self.assertIn("Flexible(child: builder(ctx))", self.modal)
        # Modal opens local copy only, not a second checkout, campaign or platform channel.
        self.assertNotRegex(self.entry + self.sheet + self.modal, r"\b(?:http|https|Uri|MethodChannel|launchUrl|Navigator|fetch|buy|redeem|purchase)\b")

    def test_prices_and_quota(self):
        self.assertNotIn("¥18／永久", self.text)
        for term in ["¥2／1天", "¥6／7天", "¥9.9／30天", "永久套餐已下架，不能新购", "已有的永久套餐仍按原记录生效", "¥2、¥6、¥18", "不出售永久 Pro",
                     "2 台电脑", "合计 2 台移动设备", "名额不限", "不代表无限并发", "超额设备暂停访问，不删除设备记录", "画面回到快照",
                     "续费后按当前权益恢复", "双余额正式合同"]:
            self.assertIn(term, self.text)

    def test_no_unapproved_fulfillment(self):
        for term in ["2000 积分可兑换 7 天 Pro", "不要求先购买普通会员", "双倍积分正式开放后",
                     "5000 积分，当前不可兑换", "不发放积分，不受理购买"]:
            self.assertIn(term, self.text)

    def test_old_copy_removed_from_windows(self):
        self.assertNotIn("两台电脑与一部手机", WIN)
        self.assertNotIn("购买密钥后，网页版免费开通，可在任意设备登录使用", WIN)
        self.assertIn("有效付费普通会员或有效 Pro；还须通过账号、设备与会话的独立授权", WIN)


if __name__ == "__main__":
    unittest.main(verbosity=2)

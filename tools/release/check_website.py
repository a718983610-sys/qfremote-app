"""Verify static candidate copy and links locally, not live hosting or release approval."""
import json
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

from verify_candidate_artifacts import MAX_MANIFEST_BYTES, unique_fields, verify

ROOT = Path(__file__).resolve().parents[2]
ROUTES = ("/", "/download/", "/features/", "/help/", "/pricing/", "/changelog/", "/3.0/")
APP = "https://app.qfremote.top"
PUBLIC_SEARCH = {("/help/", "faq-search"), ("/changelog/", "release-query")}


class Page(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.images, self.links, self.text = [], [], []
        self.ids, self.cards = set(), {}
        self.card = None
        self.actions, self.action = [], None
        self.collection = []
        self.descriptions = []
        self.skip_links = []
        self.focusable_main_title = False
        self.h1 = 0
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in {"form", "textarea", "select"} or (
                tag == "button" and attrs.get("type", "").lower() == "submit"):
            self.collection.append(None)
        elif tag == "input":
            search_id = attrs.get("id") if (
                attrs.get("type", "").lower() == "search" and "form" not in attrs) else None
            self.collection.append(search_id)
        if "id" in attrs:
            if attrs["id"] in self.ids:
                raise ValueError(f"duplicate anchor: {attrs['id']}")
            self.ids.add(attrs["id"])
        if tag == "meta" and (attrs.get("name") or "").casefold() == "description":
            self.descriptions.append(attrs.get("content") or "")
        if tag == "h1":
            self.h1 += 1
            self.focusable_main_title |= attrs.get("id") == "main-title" and attrs.get("tabindex") == "-1"
        elif tag == "img":
            self.images.append(attrs.get("src", ""))
        elif tag == "article" and attrs.get("class") == "download-product" and "id" in attrs:
            self.card = self.cards[attrs["id"]] = {"text": [], "links": [], "copy": []}
        elif tag == "a":
            self.links.append(attrs["href"])
            if "skip" in (attrs.get("class") or "").split():
                self.skip_links.append(attrs["href"])
            self.action = (attrs["href"], [])
            self.actions.append(self.action)
            if self.card is not None:
                self.card["links"].append(attrs["href"])
        elif self.card is not None and "data-copy" in attrs:
            self.card["copy"].append(attrs["data-copy"])

    def handle_data(self, data):
        if self.action is not None:
            self.action[1].append(data)
        if data.strip():
            self.text.append(data.strip())
            if self.card is not None:
                self.card["text"].append(data.strip())

    def handle_endtag(self, tag):
        if tag == "a":
            self.action = None
        if tag == "article":
            self.card = None


def check(root=ROOT):
    from runpy import run_path
    base = root / "website/official"
    run_path(str(Path(__file__).with_name("site_shot_slots.py")))["check_public_slots"](base)
    try:
        with (root / "server/meshcentral/public/release.json").open("rb") as source:
            raw = source.read(MAX_MANIFEST_BYTES + 1)
        if len(raw) > MAX_MANIFEST_BYTES:
            raise ValueError("release baseline too large")
        release = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        if not isinstance(release, dict) or "read" in release or not isinstance(release.get("android"), dict):
            raise ValueError("expected a direct release manifest")
    except (OSError, ValueError, RecursionError) as exc:
        raise ValueError("invalid official release baseline") from exc
    if release.get("version") != "2.4.4" or release["android"].get("version") != "2.4.4":
        raise ValueError("release baseline changed: review website copy and the 3.0 preview gate together")
    if any(row["status"] != "NOT_RUN_ARTIFACT_ABSENT" for row in verify(release, {}, "2.4.4").values()):
        raise ValueError("invalid official release baseline")
    pages = {route: Page((base / route.strip("/") / "index.html").read_text(encoding="utf-8"))
             for route in ROUTES}
    summary_requirements = {
        "/3.0/": ("Windows", "Android", "网页", "iPhone/iPad", "3.0 尚未正式发布"),
        "/download/": ("Windows", "Android", "2.4.4", "iPhone/iPad 暂无下载", "3.0 未发布"),
    }
    for route, required in summary_requirements.items():
        descriptions = pages[route].descriptions
        if (len(descriptions) != 1 or not all(word in descriptions[0] for word in required)
                or re.search(r"3\.0\s*(?:已正式发布|现已发布|已开放下载|正式发布(?![前后时]))", descriptions[0])):
            raise ValueError(f"{route}: release description must distinguish current downloads from preview")
    allowed = {APP, APP + "/", APP + "/forum", "https://qfremote.top"}
    policies = {APP + "/terms", APP + "/privacy"}
    seen, links = set(), []
    for route, page in pages.items():
        if any((route, field) not in PUBLIC_SEARCH for field in page.collection):
            raise ValueError(f"{route}: feedback collection is not open")
        for fragment in page.text:
            if re.search(r"3\.0\s*(?:已正式发布|现已发布|正式发布(?![前后时]))", fragment):
                raise ValueError(f"{route}: unverified release announcement")
        if page.skip_links != ["#main-title"] or not page.focusable_main_title:
            raise ValueError(f"{route}: invalid skip link or focus target")
        if page.h1 != 1 or not policies.issubset(page.links):
            raise ValueError(f"{route}: check heading and policy links")
        if route != "/3.0/" and "正式版本记录 v2.4.4" not in page.text:
            raise ValueError(f"{route}: incorrect current version")
        for raw in page.images:
            u = urlsplit(urljoin(route, raw))
            path = (base / unquote(u.path).lstrip("/")).resolve()
            if u.scheme or u.netloc or not path.is_relative_to(base) or not path.is_file() or not path.stat().st_size:
                raise ValueError(f"{route}: missing local image {raw}")
            seen.add(path)
        for raw in page.links:
            # Suppress private destinations in the report as well as on the page.
            if re.match(r"mailto\s*:", unquote(raw).lstrip(), re.IGNORECASE):
                raise ValueError(f"{route}: direct mail link is not allowed")
            u = urlsplit(urljoin(route, raw))
            if u.scheme or u.netloc:
                if raw not in allowed | policies:
                    links.append((route, raw))
            elif not raw:
                raise ValueError(f"{route}: broken internal link {raw}")
            elif u.path not in pages:
                # Extra local pages (for example /invite/ campaigns) are valid
                # relative to the same candidate site even though they are not
                # one of the seven main routes checked for copy above.
                target = base / unquote(u.path).lstrip("/")
                if u.path.endswith("/"):
                    target = target / "index.html"
                if u.fragment or not target.is_file():
                    raise ValueError(f"{route}: broken internal link {raw}")
            elif u.fragment and unquote(u.fragment) not in pages[u.path].ids:
                raise ValueError(f"{route}: broken internal link {raw}")
    if not seen:
        raise ValueError("no local images verified")
    if sorted(links) != sorted(("/download/", item["url"]) for item in [release, release["android"]]):
        raise ValueError("unexpected external link or candidate download")
    cards = pages["/download/"].cards
    if set(cards) != {"windows", "android", "apple"}:
        raise ValueError("missing or unexpected download card")
    for platform, item in (("windows", release), ("android", release["android"])):
        card = cards[platform]
        size = item["size"]
        mib = f"{size / 2**20:.1f} MiB"
        sha = item["sha256"]
        name = urlsplit(item["url"]).path.rsplit("/", 1)[-1]
        fields = {item["version"], name, mib, f"{size:,} B（{mib}）", sha}
        if (not fields.issubset(card["text"]) or item["url"] not in card["links"]
                or not re.fullmatch("[0-9a-f]{64}", sha) or card["copy"] != [sha]):
            raise ValueError(f"{platform}: release manifest, displayed fields, link or copy value differ")
    apple = cards["apple"]
    # Apple exposes only explicit local navigation and preview/help, never a package.
    apple_help_links = (
        "/changelog/#v3-0-0", "#apple-install-guide",
        "#apple", "/help/#apple-install-answer", "#upgrade-apple", "#download-platform-apple",
        "/changelog/#v3-0-0",
        "/3.0/#preview-release-apple", "#web-access",
        APP + "/",
    )
    if (apple["copy"] or sorted(apple["links"]) != sorted(apple_help_links)
            or re.search(r"[0-9a-fA-F]{64}|\d+\s*(?:MiB|MB|字节)", "".join(apple["text"]))):
        raise ValueError("unverified Apple package metadata")
    # Check the actual action text, not just metadata elsewhere in its card.
    actions = [(url, " ".join("".join(label).split())) for url, label in pages["/download/"].actions]
    expected = [(release["url"], f'下载 Windows 版 {release["version"]}'),
                (release["android"]["url"], f'下载 Android 版 {release["android"]["version"]}')]
    expected += [("/3.0/#preview-release-" + key, label) for key, label in (
        ("windows", "查看 Windows 3.0 预览（未发布）"),
        ("android", "查看 Android 3.0 预览（未发布）"),
        ("apple", "查看 iPhone 与 iPad 3.0 预览（未发布）"),
        ("web", "查看网页版 3.0 预览（未发布）"),
    )]
    if any(actions.count(pair) != 1 or sum(text == pair[1] for _, text in actions) != 1 for pair in expected):
        raise ValueError("download action or preview label differs from the intended destination")

    # The ¥18 permanent plan is shown as retired (existing keys stay valid);
    # the four displayed durations/prices must match the published pricing page.
    expected_plans = [("1 天", "2"), ("7 天", "6"), ("30 天", "9.9"), ("已下架", "18")]
    prices = pages["/pricing/"].text
    if [(prices[i-1], prices[i+1]) for i, word in enumerate(prices) if word == "¥"] != expected_plans:
        raise ValueError("displayed plan durations and prices differ")
    required = {
        "/": ("当前下载版本 2.4.4",),
        "/download/": ("正式版发布记录v2.4.4", "苹果端放在 3.0.1", "免费签名有效期约 7 天", "检查新的到期日"),
        "/3.0/": ("3.0 尚未正式发布", "正式下载尚未开放", "不会。站长已取消原 17 个官网图位，不再放文字占位，也不用旧图、示例图、拼图或模拟器画面凑数。页面只保留经核对的功能说明与发布状态。"),
        "/changelog/": ("3.0 尚未正式发布", "最新发布记录v2.4.4"),
        "/help/": ("官网反馈表单暂未开放。", "当前没有提交或查询入口"),
        "/pricing/": ("普通四档价格不变：1 天 ¥2、7 天 ¥6、30 天 ¥9.9、永久 ¥18",
                      "1 天 ¥2／7 天 ¥6／30 天 ¥18", "不公开出售永久 Pro", "3.0 Pro 未开放购买",
                      "普通会员按账号绑定 2 台电脑和合计 2 台移动设备", "每个账号 2 台电脑，移动设备合计 2 台",
                      "不按密钥叠加", "绑定台数不限，不代表无限并发或资源",
                      "普通会员仍在有效期内", "3.0 预览规则：2000 积分兑 7 天 Pro，无需先购买普通会员；本页当前不开放兑换。", "5000 积分，当前不可兑换"),
    }
    for route, phrases in required.items():
        text = "".join(pages[route].text)
        for phrase in phrases:
            if phrase not in text:
                raise ValueError(f"{route}: missing disclosure: {phrase}")
        if route == "/3.0/" and re.search(r"3\.0\s*正式发布(?!前|后|时)", text):
            raise ValueError("preview page claims that 3.0 is already released")
        if re.search(r"随\s*3\.0\s*发布|会自动续签|数据不丢|一枚密钥仅可绑定|不限设备数量|自动降级为普通权益", text):
            raise ValueError(f"{route}: unverified release or membership promise")
    print(f"{len(pages)} website pages: {len(seen)} local images, internal links, policies, "
          "two 2.4.4 package records and preview boundaries checked offline. Not release acceptance.")


if __name__ == "__main__":
    check()

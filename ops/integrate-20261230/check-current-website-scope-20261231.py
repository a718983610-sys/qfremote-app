"""Static preview and FAQ copy evidence only; no website or product execution."""
from pathlib import Path
import subprocess
import sys

BASE = "f15a6a12609ec56ff08c16b213d84e32b7a033d1"
PREVIEW = "website/live-snapshot-20261230/3.0/index.html"
FAQ = "website/live-snapshot-20261230/help/index.html"
CHECK = "ops/integrate-20261230/check-current-website-scope-20261231.py"
WORKFLOW = ".github/workflows/website-scope-copy-20261231.yml"
REPLACEMENTS = {
    PREVIEW: [
        ("按手机屏幕宽度调整常用操作的位置和触控区域。", "iPhone 原生客户端列入 3.0.1 规划，敬请期待；网页端以正式说明为准。"),
        ("优化横屏和窄分屏下的设备列表与会话切换。", "iPad 原生客户端列入 3.0.1 规划，敬请期待。"),
        ("iPhone 和 iPad 暂未公布实机画面。", "iPhone 和 iPad 原生客户端列入 3.0.1 规划，敬请期待。"),
        ("3.0 尚未开放下载。Windows、Android、iPhone 和 iPad 四端发布后，将在下载中心提供新版安装包。", "3.0 尚未开放下载。3.0 规划范围为 Windows、Android 和网页端；iPhone 与 iPad 原生客户端列入 3.0.1 规划，敬请期待。实际下载与开放时间以正式发布说明为准。"),
        ("iPhone 与 iPad 版", "iPhone 与 iPad 原生版（3.0.1）"),
    ],
    FAQ: [
        ("iPhone 和 iPad 客户端尚未开放下载。", "iPhone 和 iPad 原生客户端列入 3.0.1 规划，敬请期待。"),
    ],
}

def git(*args):
    return subprocess.check_output(["git", *args])

print("HEAD=" + git("rev-parse", "HEAD").decode().strip())
allowed = set(REPLACEMENTS) | {CHECK, WORKFLOW}
changed = {p for p in git("diff","--name-only","-z",BASE,"HEAD").decode().split("\0") if p}
assert changed <= allowed, "unexpected path changed"
assert git("diff","--exit-code",BASE,"HEAD","--",".",*(":(exclude)"+p for p in sorted(allowed))) == b""
print("OUTSIDE_SCOPE_FILES_UNCHANGED PASS")
matches = 0
total = sum(len(v) for v in REPLACEMENTS.values())
exact = []
for path, pairs in REPLACEMENTS.items():
    expected = git("show", f"{BASE}:{path}")
    actual = Path(path).read_bytes()
    for old, new in pairs:
        a, b = old.encode(), new.encode()
        assert expected.count(a) == 1, "pinned baseline changed or ambiguous copy"
        expected = expected.replace(a,b)
        matches += actual.count(a)==0 and actual.count(b)==1
    exact.append(actual == expected)
print("BASE_INCONSISTENT_SCOPE 0/" + str(total))
print(f"CURRENT_SCOPE_COPY_REPLACEMENTS {matches}/{total}")
preview = Path(PREVIEW).read_text(encoding="utf-8")
assert "3.0 尚未开放下载。" in preview and "当前正式版仍为 2.4.4" in preview
print("UNPUBLISHED_3_0_AND_2_4_4_STATUS_PRESERVED PASS")
if matches != total or not all(exact):
    print(f"EXACT_COPY_ONLY_PAGES {sum(exact)}/{len(exact)}")
    print("STATIC_SCOPE_REVIEW_FAIL; no deployment or publication")
    sys.exit(1)
print("EXACT_COPY_ONLY_PAGES 2/2")
print("ALL_OTHER_PAGE_BYTES_AND_LINKS_UNCHANGED PASS")
print("STATIC COPY ONLY; no site build, download, product run, release, or deployment.")
print("FORMAL_ACCEPTANCE 0/8")

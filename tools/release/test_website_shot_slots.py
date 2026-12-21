"""No visible placeholder can be filled with an unverified visual."""
import contextlib
import io
from pathlib import Path
import shutil
import tempfile
import unittest

from check_website import ROOT, check


class WebsiteShotSlots(unittest.TestCase):
    def test_release_check_rejects_visuals_missing_slot_and_premature_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            site = fixture / "website/official"
            page = site / "features/index.html"
            original = page.read_text()
            slot = 'data-slot="F-01"'
            notice = '<div class="shot-awaiting">'
            self.assertIn(slot, original)
            for changed in (
                original.replace(slot, 'data-slot="F-09"', 1),
                original.replace(notice, notice + '<svg><rect width="10" height="10"/></svg>', 1),
                original.replace(notice, '<div class="shot-awaiting" style="background-image:url(old.png)">', 1),
                original.replace(notice, '<div class="shot-awaiting" hidden>', 1),
                original.replace(notice, notice + '<a href="#main-title">未核验图</a>', 1),
                original.replace(notice, '<div class="shot-awaiting-removed">', 1),
            ):
                with self.subTest(case=changed[:80]), self.assertRaisesRegex(ValueError, "shot slot"):
                    page.write_text(changed)
                    check(fixture)
            title = '<strong>新版实拍待验收</strong>'
            copy = '<span>未放入示例图。可先查看本页功能说明和发布状态。</span>'
            for label, changed in (
                ('empty notice', original.replace(title + copy, '', 1)),
                ('hidden notice', original.replace(notice, '<div class="shot-awaiting" aria-hidden="true">', 1)),
                ('hidden title', original.replace(title, '<strong aria-hidden="true">新版实拍待验收</strong>', 1)),
                ('missing notice close', original.replace(copy + '</div><figcaption>', copy + '<figcaption>', 1)),
                ('unrelated caption nest', original.replace(copy + '</div><figcaption>', copy + '</div><span><figcaption>', 1)),
            ):
                with self.subTest(label=label):
                    page.write_text(changed)
                    with contextlib.redirect_stdout(io.StringIO()), self.assertRaisesRegex(ValueError, "shot slot"):
                        check(fixture)
            page.write_text(original.replace('<main ', '<p>QFRemote 3.0 现已发布。</p><main ', 1))
            self.assertNotEqual(page.read_text(), original)
            with self.assertRaisesRegex(ValueError, "unverified release"):
                check(fixture)
            # IDs and captions can all remain valid while the page presents the
            # shots in the wrong order. Swap both identifiers as complete pairs.
            swapped = original.replace("F-01", "TEMP-SLOT").replace("F-02", "F-01").replace("TEMP-SLOT", "F-02")
            self.assertNotEqual(swapped, original)
            page.write_text(swapped)
            with self.assertRaisesRegex(ValueError, "shot slot order"):
                check(fixture)
            page.write_text(original)
            with contextlib.redirect_stdout(io.StringIO()):
                check(fixture)

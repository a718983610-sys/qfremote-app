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
            page.write_text(original.replace('<main ', '<p>QFRemote 3.0 现已发布。</p><main ', 1))
            self.assertNotEqual(page.read_text(), original)
            with self.assertRaisesRegex(ValueError, "unverified release"):
                check(fixture)
            page.write_text(original)
            with contextlib.redirect_stdout(io.StringIO()):
                check(fixture)

"""The 17 public screenshot placeholders were cancelled; none may reappear."""
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CHECK = runpy.run_path(str(Path(__file__).with_name("site_shot_slots.py")))["check_public_slots"]


class WebsiteShotSlots(unittest.TestCase):
    def test_cancelled_slots_stay_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp) / "website/official"
            shutil.copytree(ROOT / "website/official", fixture)
            CHECK(fixture)
            page = fixture / "features/index.html"
            original = page.read_text(encoding="utf-8")
            for injected in (
                '<figure data-slot="F-01"><div class="shot-awaiting">新版实拍待验收</div><figcaption>图位 F-01 · 待新版实拍</figcaption></figure>',
                '<figure class="slot stage-slot" data-slot="H-01"></figure>',
            ):
                with self.subTest(case=injected[:50]):
                    page.write_text(original + injected, encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "shot slot|placeholders reappeared"):
                        CHECK(fixture)
            page.write_text(original, encoding="utf-8")
            shots = fixture / "SHOTS.md"
            shots.write_text(shots.read_text(encoding="utf-8").replace("已取消原 17 个官网图位", "待补图"), encoding="utf-8")
            with self.assertRaises(ValueError):
                CHECK(fixture)


if __name__ == "__main__":
    unittest.main()

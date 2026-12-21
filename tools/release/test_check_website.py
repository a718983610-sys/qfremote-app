"""Regression for the approved Apple help links and unreleased-package boundary."""
import contextlib
import io
from pathlib import Path
import shutil
import tempfile
import unittest

from check_website import ROOT, check


class OfficialDownloadGate(unittest.TestCase):
    def test_exact_checkout_accepts_existing_local_apple_help(self):
        with contextlib.redirect_stdout(io.StringIO()):
            check(ROOT)

    def test_apple_card_keeps_blocking_unverified_package_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            download = fixture / "website/official/download/index.html"
            original = download.read_text()
            marker = 'id="apple-install-title">'
            self.assertEqual(original.count(marker), 1)
            for unexpected in (
                '<span>16 MiB</span>',
                '<a href="#web-access">另一个入口</a>',
                '<a href="/changelog/">混入正式版本入口</a>',
            ):
                with self.subTest(unexpected=unexpected):
                    download.write_text(original.replace(marker, marker + unexpected))
                    with self.assertRaisesRegex(ValueError, "unverified Apple package metadata"):
                        check(fixture)
            apple_preview = 'href="/3.0/#preview-release-apple">查看 iPhone 与 iPad 3.0 预览（未发布）</a>'
            self.assertEqual(original.count(apple_preview), 1)
            download.write_text(original.replace(apple_preview, apple_preview.replace('preview-release-apple', 'preview-release-windows')))
            with self.assertRaisesRegex(ValueError, "unverified Apple package metadata"):
                check(fixture)
            self.assertEqual(original.count('href="#download-platform-apple"'), 1)
            download.write_text(original.replace('href="#download-platform-apple"', 'href="#download-platform-web"'))
            with self.assertRaisesRegex(ValueError, "unverified Apple package metadata"):
                check(fixture)
            download.write_text(original.replace(
                marker, marker + '<a href="https://qfremote.top/dl/unverified.ipa">未验证 Apple 安装包</a>',
            ))
            with self.assertRaisesRegex(ValueError, "unexpected external link or candidate download"):
                check(fixture)


if __name__ == "__main__":
    unittest.main()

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

    def test_cta_labels_and_platform_preview_destination_are_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            page = fixture / "website/official/download/index.html"
            source = page.read_text()
            for before, after in (
                ("下载 Windows 版 2.4.4", "下载 Windows 版 3.0"),
                ("下载 Android 版 2.4.4", "下载 Windows 版 2.4.4"),
                ("preview-release-windows", "preview-release-android"),
                ("查看网页版 3.0 预览（未发布）", "查看本平台 3.0 预览（未发布）"),
            ):
                with self.subTest(before=before):
                    self.assertEqual(source.count(before), 1)
                    page.write_text(source.replace(before, after))
                    with self.assertRaisesRegex(ValueError, "download action or preview label"):
                        check(fixture)

    def test_public_help_cannot_publish_direct_email_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            help_page = fixture / "website/official/help/index.html"
            original = help_page.read_text()
            for href in ("mailto:fixture@example.invalid", "MAILTO&#58;fixture@example.invalid",
                         "mail%74o:fixture@example.invalid"):
                with self.subTest(href=href):
                    help_page.write_text(original.replace(
                        '</main>', f'<a href="{href}">示例联系</a></main>', 1))
                    with self.assertRaisesRegex(ValueError, r"/help/: direct mail link is not allowed") as err:
                        check(fixture)
                    self.assertNotIn("example.invalid", str(err.exception))

    def test_public_site_does_not_collect_feedback_while_unverified(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            page = fixture / "website/official/help/index.html"
            original = page.read_text()
            for tag in ('<form action="/feedback"></form>', '<textarea></textarea>',
                        '<input type="email">', '<button type="submit">提交</button>'):
                with self.subTest(tag=tag):
                    page.write_text(original.replace('</main>', tag + '</main>', 1))
                    with self.assertRaisesRegex(ValueError, "feedback collection is not open"):
                        check(fixture)
            page.write_text(original.replace("官网反馈表单暂未开放。", "官网反馈表单现已开放。", 1))
            with self.assertRaisesRegex(ValueError, "missing disclosure"):
                check(fixture)

    def test_official_site_refuses_ambiguous_or_pending_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            baseline = (ROOT / relative).read_text()
            for name, raw in (
                ("duplicate", '{"version":"3.0.0",' + baseline.lstrip()[1:]),
                ("pending", '{"_pending":false,' + baseline.lstrip()[1:]),
                ("android_pending", baseline.replace('"android": {', '"android": {"_pending": true,', 1)),
                ("wrong_shape", '[]'),
            ):
                with self.subTest(name=name):
                    (fixture / relative).write_text(raw)
                    with self.assertRaisesRegex(ValueError, "invalid official release baseline"):
                        check(fixture)

    def test_public_descriptions_keep_the_same_release_boundary_as_page_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            for path, old, new in (
                ("3.0/index.html", "3.0 尚未正式发布，本页不提供预览安装包。",
                 "3.0 已正式发布，欢迎下载。"),
                ("download/index.html", "3.0 未发布，请先用网页版。", "3.0 已开放下载。"),
                ("download/index.html", 'name="description"/>',
                 'name="description"/><meta name="description" content="第二份摘要"/>'),
            ):
                with self.subTest(path=path, replacement=new):
                    p = fixture / "website/official" / path
                    original = p.read_text()
                    self.assertEqual(original.count(old), 1)
                    p.write_text(original.replace(old, new))
                    with self.assertRaisesRegex(ValueError, "release description"):
                        check(fixture)
                    p.write_text(original)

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

    def test_skip_link_must_target_focusable_main_title(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp)
            shutil.copytree(ROOT / "website/official", fixture / "website/official")
            relative = Path("server/meshcentral/public/release.json")
            (fixture / relative).parent.mkdir(parents=True)
            shutil.copyfile(ROOT / relative, fixture / relative)
            page = fixture / "website/official/help/index.html"
            source = page.read_text()
            for change in (
                source.replace('class="skip" href="#main-title"', 'class="skip" href="#contact"', 1),
                source.replace('id="main-title" tabindex="-1"', 'id="main-title"', 1),
            ):
                self.assertNotEqual(source, change)
                page.write_text(change)
                with self.assertRaisesRegex(ValueError, "skip link or focus target"):
                    with contextlib.redirect_stdout(io.StringIO()):
                        check(fixture)


if __name__ == "__main__":
    unittest.main()

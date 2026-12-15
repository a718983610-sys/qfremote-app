"""Offline composition and layout checks for the candidate artwork, not a release signoff."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

SITE = Path(__file__).resolve().parents[2] / "website" / "official"
SHOTS = SITE / "assets" / "shots"
ORIGIN = "https://official.invalid"
PAGES = {"/": ("H", 5), "/features/": ("F", 3), "/download/": ("D", 1), "/3.0/": ("T", 8),
         "/pricing/": ("", 0), "/help/": ("", 0), "/changelog/": ("", 0)}
RELEASE = SITE.parents[1] / "server/meshcentral/public/release.json"
VIEWS = ((320, 568), (390, 844), (667, 320), (768, 1024), (1024, 768), (1440, 900))


def verify_panels():
    """Compare decoded RGB pixels, not just dimensions or similarity scores."""
    with Image.open(SHOTS / "F-03-multi-platform.png") as montage:
        if montage.size != (2560, 1440) or montage.mode != "RGB":
            raise ValueError("unexpected F-03 size or mode")
        for filename, x, y, width in (
            ("H-01-web-session.png", 0, 0, 1704),
            ("H-02-windows-devices.png", 1720, 0, 840),
            ("H-04-web-dashboard.png", 1720, 436, 840),
        ):
            with Image.open(SHOTS / filename) as source:
                height = source.height * width // source.width
                scaled = source.convert("RGB").resize((width, height), Image.Resampling.BICUBIC)
            # Only the bottom 72 rows are omitted. Resizing an already cropped
            # input would change the filter's samples along the edge.
            panel = scaled.crop((0, 0, width, height - 72))
            actual = montage.crop((x, y, x + width, y + panel.height))
            if ImageChops.difference(panel, actual).getbbox() is not None:
                raise ValueError(f"F-03 panel differs from {filename}")
            print(f"F-03: {filename} at ({x},{y}) {width}x{panel.height} RGB exact")


MEASURE = """async figure => {
    const image = figure.querySelector('img');
    const caption = figure.querySelector('figcaption');
    await image.decode();
    await document.fonts.ready;
    const bounds = figure.getBoundingClientRect();
    const inside = node => {
        const r = node.getBoundingClientRect();
        return node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})
            && r.width > 0 && r.height > 0
            && r.left >= bounds.left - 1 && r.right <= bounds.right + 1
            && r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1;
    };
    return {
        source: new URL(image.currentSrc).pathname,
        noPlaceholder: getComputedStyle(figure, "::before").borderStyle !== "dashed",
        decoded: image.naturalWidth > 0 && image.naturalHeight > 0
            && image.naturalWidth === Number(image.getAttribute('width'))
            && image.naturalHeight === Number(image.getAttribute('height')),
        contained: inside(image) && getComputedStyle(image).objectFit === 'contain'
            && bounds.left >= -1 && bounds.right <= innerWidth + 1,
        caption: inside(caption) && caption.textContent.includes('3.0 预览')
            && parseFloat(getComputedStyle(caption).fontSize) >= 12
            && caption.scrollHeight <= caption.clientHeight + 1
            && caption.scrollWidth <= caption.clientWidth + 1
            && image.getBoundingClientRect().bottom <= caption.getBoundingClientRect().top + 1,
    };
}"""


def verify_install_guides(page):
    # All three cards previously sent users to a FAQ about the controlled PC.
    # A valid fragment is insufficient: check the actual revealed platform content.
    for platform, target, keyword in (
        ("windows", "install-platform-panel-0", "EXE"),
        ("android", "install-platform-panel-1", "APK"),
        ("apple", "apple-install-guide", "AltStore"),
    ):
        link = page.locator("#" + platform).get_by_role("link", name="查看安装说明")
        link.click()
        expect(page).to_have_url(f"{ORIGIN}/download/#{target}")
        guide = page.locator("#" + target)
        expect(guide).to_be_in_viewport()
        expect(guide).to_contain_text(keyword)
        if platform == "apple":
            expect(guide.locator("ol")).to_be_visible()
        else:
            tab = page.locator(f'button[aria-controls="{target}"]')
            expect(tab).to_have_attribute("aria-selected", "true")


def verify_copy(page):
    # No system clipboard access. The visible control name is the package
    # aria-label. Receipts stay on that card. A rejected modern clipboard
    # must not fall back to execCommand or move focus.
    release = json.loads(RELEASE.read_text(encoding="utf-8"))
    for platform, entry, accessible in (
        ("windows", release, "复制 Windows 安装包 SHA-256"),
        ("android", release["android"], "复制 Android 安装包 SHA-256"),
    ):
        card = page.locator("#" + platform)
        button = card.get_by_role("button", name=accessible, exact=True)
        expect(button).to_be_visible()
        expect(card.locator(".sha-value")).to_have_text(entry["sha256"])
        status = card.locator("[data-copy-status]")
        for succeeds in (True, False):
            page.evaluate("""ok => {
                window.copied = [];
                window.legacyCopies = 0;
                Object.defineProperty(navigator, "clipboard", {configurable: true, value: {
                    writeText: async value => {
                        window.copied.push(value);
                        if (!ok) throw Error("test: unavailable");
                    }
                }});
                document.execCommand = () => { window.legacyCopies++; return false; };
            }""", succeeds)
            button.click()
            expect(status).to_have_text("已复制完整 SHA-256。" if succeeds else "未能复制，请手动选择校验码。")
            expect(page.locator("#toast")).to_be_hidden()
            expect(button).to_be_enabled()
            expect(button).to_be_focused()
            if page.evaluate("window.copied") != [entry["sha256"]]:
                raise ValueError(f"{platform}: wrong SHA-256 sent to clipboard stub")
            if page.evaluate("window.legacyCopies") != 0:
                raise ValueError(f"{platform}: async clipboard result fell back to execCommand")


def verify_layout(executable):
    # Serve only checked-in pages and assets using Playwright interception.
    # No HTTP server, production domain, real accounts or device state.
    files = {url: SITE / url.lstrip("/") / "index.html" for url in PAGES}
    for path in (SITE / "assets").rglob("*"):
        if path.is_file() and path.resolve().is_relative_to(SITE):
            files["/" + path.relative_to(SITE).as_posix()] = path
    rejected = []

    def serve(route):
        url = urlsplit(route.request.url)
        if (route.request.method != "GET" or f"{url.scheme}://{url.netloc}" != ORIGIN
                or url.path not in files):
            rejected.append(url.path)
            route.abort()
        else:
            route.fulfill(path=files[url.path])

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, executable_path=executable)
        print(f"Chromium {browser.version}")
        context = browser.new_context(
            offline=True, service_workers="block", reduced_motion="reduce", locale="zh-CN"
        )
        context.route("**/*", serve)
        page = context.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        for width, height in VIEWS:
            page.set_viewport_size({"width": width, "height": height})
            for url, (prefix, count) in PAGES.items():
                page.goto(ORIGIN + url)
                if page.locator("figure[data-slot]").count() != count:
                    raise ValueError(f"wrong number of shot slots on {url}")
                for n in range(1, count + 1):
                    slot = f"{prefix}-{n:02d}"
                    figure = page.locator(f'figure[data-slot="{slot}"]')
                    # H-05 lives under a non-default tab. Exercise its real
                    # control rather than forcing the panel visible via CSS.
                    panel = figure.evaluate("el => el.closest('[role=tabpanel]')?.id")
                    if panel:
                        tab = page.locator(f'button[role="tab"][aria-controls="{panel}"]')
                        tab.click()
                        if tab.get_attribute("aria-selected") != "true":
                            raise ValueError(f"tab did not activate for {slot}")
                    figure.scroll_into_view_if_needed()
                    # The browser may not have scheduled a lazy load in the
                    # same animation frame as the scroll.
                    page.wait_for_function(
                        """id => {
                            const img = document.querySelector('figure[data-slot="' + id + '"] img');
                            return img.complete && img.naturalWidth > 0;
                        }""", arg=slot)
                    metrics = figure.evaluate(MEASURE)
                    filename, = SHOTS.glob(f"{slot}-*.png")
                    if (metrics["source"] != f"/assets/shots/{filename.name}"
                            or not all(metrics.values())):
                        raise ValueError(f"{width}x{height} {slot}: {metrics}")
                if url == "/download/":
                    verify_copy(page)
                    verify_install_guides(page)
                    print(f"{width}x{height}: 4 mocked SHA copy outcomes, Windows, Android and Apple install guides reached")
                if page.evaluate("document.documentElement.scrollWidth > innerWidth + 1"):
                    raise ValueError(f"horizontal page overflow at {width}x{height}: {url}")
                if rejected or errors:
                    raise ValueError(f"unexpected requests: {rejected}; page errors: {errors}")
                print(f"{width}x{height} {url}: {count} decoded, contained and captioned")
        context.close()
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Chromium executable; default: Playwright's Chromium")
    args = parser.parse_args()
    verify_panels()
    verify_layout(args.chromium)
    print(f"{len(PAGES)} pages; 3/3 source panels; {sum(count for _, count in PAGES.values())} slots x {len(VIEWS)} viewports. Not a signoff.")

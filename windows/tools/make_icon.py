#!/usr/bin/env python3
"""Derive QFRemote Standard A icons from the pinned approved 1024 PNG.

Once installed, windows/build/icon-1024.png is the canonical input, never the
512 derivative. To provision an isolated tree from the approved original, pass
--source /path/to/icon-1024-v3-new.png. No circle mask, crop, repaint or alpha
fill is applied. This handles 16 product-icon slots; not Pro asset generation.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
CANONICAL = ROOT / "windows/build/icon-1024.png"
CANONICAL_SHA256 = "6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0"
CANONICAL_SIZE = 969971
WINDOWS_ICO = (16, 20, 24, 32, 48, 64, 128, 256)
WEB_ICO = (16, 32, 48)
ANDROID_SIZES = {"mdpi":48, "hdpi":72, "xhdpi":96, "xxhdpi":144, "xxxhdpi":192}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def corners(image):
    n = image.width - 1
    return tuple(image.getpixel(p)[3] for p in ((0, 0), (0, n), (n, 0), (n, n)))


def frame(source, size):
    # At 20 and 24 the wider Lanczos lobe gives small nonzero corner alpha.
    # Bicubic keeps all corners transparent without editing or clipping pixels.
    filt = Image.Resampling.BICUBIC if size in (20, 24) else Image.Resampling.LANCZOS
    out = source.resize((size, size), filt)
    if corners(out) != (0, 0, 0, 0):
        raise ValueError(f"Non-transparent outer corners: {size}px")
    return out


def png(img):
    out = io.BytesIO()
    img.save(out, format="PNG", compress_level=6)
    return out.getvalue()


def ico(source, sizes):
    frames = [frame(source, size) for size in sizes]
    fp = io.BytesIO()
    frames[-1].save(fp, format="ICO", sizes=[im.size for im in frames],
                    append_images=frames[:-1])
    result = fp.getvalue()
    with Image.open(io.BytesIO(result)) as decoded:
        if decoded.ico.sizes() != {im.size for im in frames}:
            raise ValueError("Wrong ICO frames")
        for im in frames:
            wrapped = decoded.ico.getimage(im.size).convert("RGBA")
            if wrapped.tobytes() != im.tobytes():
                raise ValueError(f"ICO did not retain exact RGBA pixels: {im.size}")
    return result


def atomic_write(dst, contents):
    if dst.is_symlink() or not dst.parent.resolve().is_relative_to(ROOT):
        raise ValueError(f"Refusing an indirect/out-of-tree destination: {dst.name}")
    if dst.exists() and dst.read_bytes() == contents:
        return
    fd, temp = tempfile.mkstemp(prefix="." + dst.name + ".", dir=dst.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(contents)
        os.chmod(temp, 0o644)
        os.replace(temp, dst)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--source", type=Path, default=CANONICAL)
    raw = args.parse_args().source.read_bytes()
    if len(raw) != CANONICAL_SIZE or digest(raw) != CANONICAL_SHA256:
        raise ValueError("Not the approved Standard A original; nothing was written")
    with Image.open(io.BytesIO(raw)) as image:
        if image.format != "PNG" or image.size != (1024, 1024) or image.mode != "RGBA":
            raise ValueError("Invalid canonical PNG properties")
        source = image.copy()
    if corners(source) != (0, 0, 0, 0):
        raise ValueError("Invalid canonical transparency")

    win = ico(source, WINDOWS_ICO)
    out = {
        CANONICAL: raw,
        ROOT / "windows/build/icon.png": png(frame(source, 512)),
        ROOT / "windows/build/icon.ico": win,
        ROOT / "windows/icon.ico": win,
        ROOT / "android-app/assets/icon.png": raw,
    }
    res = ROOT / "android-app/android/app/src/main/res"
    for density, size in ANDROID_SIZES.items():
        graphic = png(frame(source, size))
        for name in ("ic_launcher.png", "ic_launcher_round.png"):
            out[res / f"mipmap-{density}" / name] = graphic

    web = ROOT / "server/webapp"
    inventory = web / "ASSETS.json"
    index = web / "index.html"
    old_json = inventory.read_text(encoding="utf-8")
    mapping = json.loads(old_json)
    old_name = mapping["files"]["favicon.ico"]
    if not re.fullmatch(r"favicon-[0-9a-f]{8}\.ico", old_name):
        raise ValueError("Unrecognized existing favicon reference")
    old_icon = web / old_name
    if not old_icon.is_file() or old_icon.is_symlink() or digest(old_icon.read_bytes())[:8] != old_name[8:16]:
        raise ValueError("Existing favicon is not content-addressed")
    fav = ico(source, WEB_ICO)
    new_name = f"favicon-{digest(fav)[:8]}.ico"
    out[web / new_name] = fav

    old_html = index.read_text(encoding="utf-8")
    old_ref = f'href="{old_name}"'
    if old_html.count(old_ref) != 1 or old_json.count('"' + old_name + '"') != 1:
        raise ValueError("Favicon reference is ambiguous")
    new_html = old_html.replace(old_ref, f'href="{new_name}"')
    new_json = old_json.replace('"' + old_name + '"', '"' + new_name + '"')
    if len(out) != 16:
        raise ValueError("Incorrect output inventory")
    for p in [*out, inventory, index, old_icon]:
        if p.is_symlink() or not p.parent.is_dir() or not p.parent.resolve().is_relative_to(ROOT):
            raise ValueError(f"Unsafe destination: {p}")
    for path, contents in out.items():
        atomic_write(path, contents)
        print(f"{path.relative_to(ROOT)}  {len(contents)}  {digest(contents)}")
    atomic_write(index, new_html.encode("utf-8"))
    atomic_write(inventory, new_json.encode("utf-8"))
    if old_name != new_name:
        old_icon.unlink()


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""仅从已确认的 1024 标准母版派生 Windows 512 PNG 和两份同内容 ICO。

build/icon-1024.png 永远是只读输入；不从较小的衍生图反向放大、重绘或补底。
"""
import hashlib
from io import BytesIO
from pathlib import Path

from PIL import Image

WINDOWS_DIR = Path(__file__).resolve().parents[1]
BUILD_DIR = WINDOWS_DIR / "build"
SRC = BUILD_DIR / "icon-1024.png"
MASTER_SHA256 = "6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0"
SIZES = [(n, n) for n in (16, 20, 24, 32, 48, 64, 128, 256)]


def derive(master, size):
    # 保持已定版的采样：Lanczos 在 20/24 档会在边角产生低透明度振铃。
    method = Image.Resampling.BICUBIC if size[0] in (20, 24) else Image.Resampling.LANCZOS
    image = master.resize(size, method)
    for x in (0, size[0] - 1):
        for y in (0, size[1] - 1):
            if image.getpixel((x, y))[3] != 0:
                raise ValueError(f"衍生图四角不透明：{size}")
    return image


def main():
    data = SRC.read_bytes()
    if hashlib.sha256(data).hexdigest() != MASTER_SHA256:
        raise ValueError("1024 标准母版 SHA-256 不匹配，未写入任何图标")
    with Image.open(BytesIO(data)) as master:
        if master.format != "PNG" or master.mode != "RGBA" or master.size != (1024, 1024):
            raise ValueError("标准母版须是 1024×1024 RGBA PNG")
        png = BytesIO()
        derive(master, (512, 512)).save(png, format="PNG")
        frames = [derive(master, size) for size in SIZES]

    ico = BytesIO()
    frames[-1].save(ico, format="ICO", sizes=SIZES, append_images=frames[:-1])
    outputs = {
        BUILD_DIR / "icon.png": png.getvalue(),
        BUILD_DIR / "icon.ico": ico.getvalue(),
        WINDOWS_DIR / "icon.ico": ico.getvalue(),
    }
    for path in outputs:
        if path.is_symlink() or (path.exists() and path.samefile(SRC)):
            raise ValueError(f"输出路径不能指向母版或符号链接：{path.name}")
    for path, content in outputs.items():
        if not path.exists() or path.read_bytes() != content:
            path.write_bytes(content)
        print(f"{path.relative_to(WINDOWS_DIR)}  {hashlib.sha256(content).hexdigest()}")


if __name__ == "__main__":
    main()

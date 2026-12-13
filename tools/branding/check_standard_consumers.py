"""Read-only verification of standard icon resources shipped by the candidate."""
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re

from PIL import Image
from preview_standard_1024 import EXPECTED_SHA, EXPECTED_SIZE

ROOT = Path(__file__).resolve().parents[2]
MASTER = (
    'windows/build/icon-1024.png',
    'android-app/assets/icon.png',
    'AppleApp/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png',
    'server/webapp/assets/theme/icon-standard-1024.png',
)
ANDROID = 'android-app/android/app/src/main/res'
EXACT_ICO = (16, 20, 24, 32, 48, 64, 128, 256)


def load(root, name):
    p = root
    for part in name.split('/'):
        p = p / part
        if p.is_symlink():
            raise ValueError(f'{name}: resource is a symlink')
    if not p.is_file() or not 0 < p.stat().st_size < 3_000_000:
        raise ValueError(f'{name}: missing or irregular resource')
    return p.read_bytes()


def verify(root):
    master = None
    for name in MASTER:
        master = load(root, name)
        if len(master) != EXPECTED_SIZE or hashlib.sha256(master).hexdigest() != EXPECTED_SHA:
            raise ValueError(f'{name}: standard work-copy bytes changed')
    checks = len(MASTER)
    with Image.open(BytesIO(master)) as source:
        def rgba(image, size, name):
            if image.size != (size, size):
                raise ValueError(f'{name}: wrong image size')
            image = image.convert('RGBA')
            if any(image.getpixel((x, y))[3] for x in (0, size-1) for y in (0, size-1)):
                raise ValueError(f'{name}: opaque corner')
            return image.tobytes()

        def compare(image, size, name, method=Image.Resampling.LANCZOS):
            nonlocal checks
            if rgba(image, size, name) != source.resize((size, size), method).tobytes():
                raise ValueError(f'{name}: differing standard pixels')
            checks += 1

        for density, size in {'mdpi':48,'hdpi':72,'xhdpi':96,'xxhdpi':144,'xxxhdpi':192}.items():
            for variant in ('ic_launcher', 'ic_launcher_round'):
                name = f'{ANDROID}/mipmap-{density}/{variant}.png'
                with Image.open(BytesIO(load(root, name))) as img:
                    compare(img, size, name)
        for name in ('windows/build/icon.png', 'website/official/assets/qfremote-brand.png'):
            with Image.open(BytesIO(load(root, name))) as img:
                compare(img, 512, name)
        manifest = json.loads(load(root, 'server/webapp/ASSETS.json'))
        favicon = manifest['files']['favicon.ico']
        if not re.fullmatch(r'favicon-[a-f0-9]{8}\.ico', favicon):
            raise ValueError('Web favicon manifest has invalid name')
        for name, sizes in (
            ('windows/build/icon.ico', EXACT_ICO), ('windows/icon.ico', EXACT_ICO),
            (f'server/webapp/{favicon}', (16, 32, 48)),
        ):
            data = load(root, name)
            if name.startswith('server/') and hashlib.sha256(data).hexdigest()[:8] != favicon[8:16]:
                raise ValueError('Web favicon manifest has invalid hash')
            with Image.open(BytesIO(data)) as img:
                if img.format != 'ICO' or img.ico.sizes() != {(n, n) for n in sizes}:
                    raise ValueError(f'{name}: wrong ICO inventory')
                for n in sizes:
                    method = (Image.Resampling.BICUBIC if n in (20, 24) else Image.Resampling.LANCZOS)
                    compare(img.ico.getimage((n, n)), n, f'{name}#{n}', method)
    return checks


if __name__ == '__main__':
    print(f'{verify(ROOT)} standard brand source/derived checks passed; no assets written')

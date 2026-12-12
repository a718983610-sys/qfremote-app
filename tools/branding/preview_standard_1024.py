"""Read-only preview for the two standard 1024px assets. Requires Pillow.

Usage: python tools/branding/preview_standard_1024.py /path/to/standard-master.png
No install/apply mode. Exit 0: both match; 1: replacement needed; 2: cannot verify.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import sys

MASTER_SIZE = 1_748_428
MASTER_SHA = "627441453dc1a71813bd82b0917f3f3d1db2e43c24f8b2af49168c5f49893e85"
EXPECTED_SIZE = 969_971
EXPECTED_SHA = "6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0"
TARGETS = ("windows/build/icon-1024.png", "android-app/assets/icon.png")


class CannotVerify(Exception):
    """Safe, path-free explanation for the command-line caller."""


def prepare(master):
    # Identify the registered file before invoking an image decoder. Never save its derivative.
    if master.is_symlink() or not master.is_file() or master.stat().st_size != MASTER_SIZE:
        raise CannotVerify("The supplied master is not the registered regular PNG file.")
    with master.open("rb") as handle:
        raw = handle.read(MASTER_SIZE + 1)
    if len(raw) != MASTER_SIZE or hashlib.sha256(raw).hexdigest() != MASTER_SHA:
        raise CannotVerify("The supplied master does not match the registered fingerprint.")
    try:
        from PIL import Image
    except ImportError:
        raise CannotVerify("Pillow is required to verify the conversion.") from None
    with Image.open(io.BytesIO(raw)) as image:
        if image.format != "PNG" or image.mode != "RGBA" or image.size != (1254, 1254):
            raise CannotVerify("Unexpected input format, channels or dimensions.")
        # Full canvas, uniform scale; no movement, recolouring or compositing.
        with image.resize((1024, 1024), Image.Resampling.LANCZOS) as resized:
            buf = io.BytesIO()
            resized.save(buf, format="PNG", compress_level=6)
    result = buf.getvalue()
    if len(result) != EXPECTED_SIZE or hashlib.sha256(result).hexdigest() != EXPECTED_SHA:
        raise CannotVerify("The encoder output differs from the registered working copy.")
    return result


def target_status(root, relative, reference):
    path = root
    for part in Path(relative).parts:
        path = path / part
        if path.is_symlink():
            raise CannotVerify("A target path contains a symlink; nothing was followed.")
    try:
        info = path.stat()
    except FileNotFoundError:
        return "MISSING"
    if not stat.S_ISREG(info.st_mode):
        raise CannotVerify("A target is not a regular file.")
    if info.st_size != len(reference):
        return "WOULD_REPLACE"
    with path.open("rb") as handle:
        return "MATCH" if handle.read(len(reference) + 1) == reference else "WOULD_REPLACE"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("master", type=Path, help="user-supplied registered standard master")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2],
                        help="checkout to inspect (default: this repository)")
    args = parser.parse_args(argv)
    try:
        if not args.root.is_dir():
            raise CannotVerify("The requested checkout directory does not exist.")
        ref = prepare(args.master)
        records = {path: target_status(args.root, path, ref) for path in TARGETS}
    except CannotVerify as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except (OSError, ValueError):
        print("Could not safely read and verify the supplied files.", file=sys.stderr)
        return 2
    print(json.dumps({"writes": False, "expectedBytes": len(ref), "sha256": EXPECTED_SHA,
                      "targets": records}, indent=2))
    return int(any(s != "MATCH" for s in records.values()))


if __name__ == "__main__":
    raise SystemExit(main())

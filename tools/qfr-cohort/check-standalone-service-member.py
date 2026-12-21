"""Validate independent QFCore archive members without installing or running anything."""

import argparse
from pathlib import Path
import re
import stat
from zipfile import BadZipFile, ZipFile

PREFIX = "server/product-session/"
MEMBER = re.compile(r"server/product-session/[a-zA-Z0-9][a-zA-Z0-9.-]+")
RUNTIME_ROOT = "/opt/qfremote-product-session/server/product-session/"
UNITS = {
    PREFIX + "qfremote-product-session.service":
        "/usr/bin/env node " + RUNTIME_ROOT + "standalone.cjs",
    PREFIX + "qfremote-product-session-isolated-web.service":
        "/usr/bin/node " + RUNTIME_ROOT + "signed-web-service.cjs",
}
RECEIPTS = {"COMMIT.txt", "TREE.txt", "MANIFEST.sha256", "README.zh-CN.md"}


def check(file, expected=None):
    with ZipFile(file) as archive:
        rows = archive.infolist()
        names = {row.filename for row in rows}
        if len(names) != len(rows):
            raise ValueError("duplicate package member")
        for row in rows:
            mode = stat.S_IFMT(row.external_attr >> 16)
            if (row.is_dir() or mode not in {0, stat.S_IFREG} or
                    (row.filename not in RECEIPTS and not MEMBER.fullmatch(row.filename))):
                raise ValueError("member outside independent QFCore payload")
        if expected is not None and names != expected | RECEIPTS:
            raise ValueError("package differs from the commit member manifest")
        units = {name for name in names if name.endswith(".service")}
        if units != set(UNITS):
            raise ValueError("unexpected service unit set")
        for name,start in UNITS.items():
            if archive.getinfo(name).file_size > 16_384:
                raise ValueError("unexpected service unit size")
            lines = archive.read(name).decode("utf-8").splitlines()
            if [line.strip() for line in lines if re.match(r"\s*ExecStart\s*=", line)] != ["ExecStart=" + start]:
                raise ValueError("unexpected service launcher")
            if "-isolated-web." in name and any(re.fullmatch(r"\s*\[\s*Install\s*\]\s*", line) for line in lines):
                raise ValueError("isolated Web service must not be install-enabled")
    print("Standalone archive: two approved QFCore units; isolated Web not auto-enabled.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--manifest", type=Path)
    args = parser.parse_args()
    try:
        expected = set(args.manifest.read_text(encoding="utf-8").splitlines()) if args.manifest else None
        check(args.archive, expected)
    except (OSError, ValueError, BadZipFile) as exc:
        parser.exit(1, f"standalone archive refused: {exc}\n")


if __name__ == "__main__":
    main()

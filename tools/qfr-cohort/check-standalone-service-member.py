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
# This is a conservative literal scan of shipped runtime sources, not a
# dependency or execution proof. Do not interpret test assertions or docs as imports.
MAX_RUNTIME_BYTES = 2 * 1024 * 1024
RETIRED_RUNTIME = re.compile(
    rb"""['"`][^'"`\r\n]*(?:/(?:meshcentral|console-engine|control\.ashx|lock/devices|api/device/(?:resolve|presence))|meshcentral\.service)(?=[/?#'"`])""",
    re.I,
)
BARE_RETIRED_PACKAGE = re.compile(rb"""['"`]meshcentral(?=[/'"`])""", re.I)
RETIRED_UNIT_REFERENCE = re.compile(
    r"(?<![a-z0-9_.@-])meshcentral\.service(?![a-z0-9_.@-])", re.I
)
RECEIPTS = {"COMMIT.txt", "TREE.txt", "MANIFEST.sha256", "README.zh-CN.md"}


CONFINEMENT = {
    "DynamicUser": "yes",
    "WorkingDirectory": "/opt/qfremote-product-session",
    "NoNewPrivileges": "yes",
    "ProtectSystem": "strict",
    "ProtectHome": "yes",
    "PrivateTmp": "yes",
    "PrivateDevices": "yes",
    "RestrictAddressFamilies": "AF_UNIX AF_INET",
    "UMask": "0077",
}


def check_confinement(lines, name):
    section = None
    seen = {}
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        if line.endswith(chr(92)):
            raise ValueError(f"unsupported service confinement continuation in {name}")
        if match := re.fullmatch(r"\[\s*([^\]]+?)\s*\]", line):
            section = match[1]
            continue
        key, sep, value = line.partition("=")
        key = key.strip()
        if sep and key in CONFINEMENT:
            if section != "Service" or key in seen or value.strip() != CONFINEMENT[key]:
                raise ValueError(f"invalid service confinement setting {key} in {name}")
            seen[key] = value.strip()
    if seen != CONFINEMENT:
        raise ValueError(f"missing service confinement settings in {name}")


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
            check_confinement(lines, name)
            if any(RETIRED_UNIT_REFERENCE.search(line) for line in lines
                   if not line.lstrip().startswith(("#", ";"))):
                raise ValueError(f"known retired service reference in {name}")
            if "-isolated-web." in name and any(re.fullmatch(r"\s*\[\s*Install\s*\]\s*", line) for line in lines):
                raise ValueError("isolated Web service must not be install-enabled")
        runtime = sorted(name for name in names if name.endswith((".js", ".cjs", ".mjs", ".service"))
                         and not name.endswith((".test.js", ".test.cjs", ".test.mjs")))
        for name in runtime:
            if archive.getinfo(name).file_size > MAX_RUNTIME_BYTES:
                raise ValueError(f"cannot scan oversized standalone runtime member: {name}")
            payload = archive.read(name)
            if RETIRED_RUNTIME.search(payload) or BARE_RETIRED_PACKAGE.search(payload):
                raise ValueError(f"known retired runtime marker in {name}")
    print("Standalone archive: approved launchers and required unit confinement settings; isolated Web not auto-enabled.")
    print(f"Known retired runtime markers absent in {len(runtime)} standalone runtime members.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--manifest", type=Path)
    args = parser.parse_args()
    try:
        expected = None
        if args.manifest:
            entries = args.manifest.read_text(encoding="utf-8").splitlines()
            expected = set(entries)
            if len(entries) != len(expected):
                raise ValueError("duplicate commit manifest entry")
            if not entries or any(not MEMBER.fullmatch(entry) for entry in entries):
                raise ValueError("invalid commit manifest entry")
        check(args.archive, expected)
    except (OSError, ValueError, BadZipFile) as exc:
        parser.exit(1, f"standalone archive refused: {exc}\n")


if __name__ == "__main__":
    main()

"""Reject known MC transport payload markers in a 3.0 candidate Web archive.

Pass does not substitute for an independent runtime/dependency check.
"""
import re
import sys
from zipfile import ZipFile

RETIRED_ROUTE = rb"/(?:console-engine|meshcentral|control\.ashx)"
MARKERS = {
    "legacy control socket": re.compile(
        rb"new\s+WebSocket\([^;\r\n]*/control\.ashx\b", re.I
    ),
    "retired route literal": re.compile(
        rb"""['"`][^'"`\r\n]*""" + RETIRED_ROUTE + rb"""(?=[/?#'"`])""", re.I
    ),
    "retired HTML asset address": re.compile(
        rb"\b(?:src|href)\s*=\s*[^\s'\x22<>]*" + RETIRED_ROUTE + rb"(?=[/?#\s>])", re.I
    ),
    "retired CSS asset address": re.compile(
        rb"\burl\(\s*[^\s'\x22()]*" + RETIRED_ROUTE + rb"(?=[/?#\s)])", re.I
    ),
}
with ZipFile(sys.argv[1]) as archive:
    scope = [name for name in archive.namelist()
             if name.startswith("web/") and name.lower().endswith((".js", ".mjs", ".html", ".css"))]
    if "web/index.html" not in scope or not any(name.lower().endswith(".js") for name in scope):
        sys.exit("Cannot inspect Web runtime: expected Web HTML and JS members")
    hits = []
    for name in scope:
        data = archive.read(name)
        hits.extend((name, label) for label, pattern in MARKERS.items() if pattern.search(data))
if hits:
    sys.exit("Known legacy transport remains:\n" + "\n".join(f"{path}: {label}" for path, label in hits))
print(f"No configured legacy transport markers in {len(scope)} Web runtime files")

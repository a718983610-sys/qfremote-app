"""Reject known MC transport payload markers in a 3.0 candidate Web archive.

Pass does not substitute for an independent runtime/dependency check.
"""
import re
import sys
from zipfile import ZipFile

MARKERS = {
    "legacy control socket": re.compile(
        rb"new\s+WebSocket\([^;\r\n]*/control\.ashx", re.I
    ),
    "legacy iframe route value": re.compile(
        rb"""['"`][^'"`\r\n]*/console-engine[^'"`\r\n]*['"`]""", re.I
    ),
    "legacy embed route value": re.compile(
        rb"""['"`][^'"`\r\n]*/meshcentral(?:[/?#][^'"`\r\n]*)?['"`]""", re.I
    ),
}
with ZipFile(sys.argv[1]) as archive:
    scope = [name for name in archive.namelist() if name.startswith("web/") and name.endswith((".js", ".mjs", ".html"))]
    if not scope or "web/index.html" not in scope or not any(name.endswith(".js") for name in scope):
        sys.exit("Cannot inspect Web runtime: expected Web HTML and JS members")
    hits = [
        (name, label) for name in scope for label, pattern in MARKERS.items()
        if pattern.search(archive.read(name))
    ]
if hits:
    sys.exit("Known legacy transport remains:\n" + "\n".join(f"{path}: {label}" for path, label in hits))
print(f"No configured legacy transport markers in {len(scope)} Web runtime files")

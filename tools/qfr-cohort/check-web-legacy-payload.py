"""Reject known MC transport payload markers in a 3.0 candidate Web archive.

Pass does not substitute for an independent runtime/dependency check.
"""
import re
import sys
from zipfile import BadZipFile, ZipFile

# The 3.0 Web directory uses /license/api/qfcore/directory, not these retired
# 2.4.4 paths. Keep this policy scoped to the candidate archive.
RETIRED_ROUTE = rb"/(?:console-engine|meshcentral|control\.ashx|lock/devices|license/api/relays|api/device/(?:resolve|presence))"
RUNTIME_SUFFIXES = (".js", ".mjs", ".html", ".htm", ".xhtml", ".css", ".svg")
MAX_MEMBER = 4 * 1024 * 1024
MAX_RUNTIME = 16 * 1024 * 1024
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
if len(sys.argv) != 2:
    sys.exit(f"Usage: {sys.argv[0]} <Web artifact archive>")
try:
    with ZipFile(sys.argv[1]) as archive:
        entries = archive.infolist()
        names = {entry.filename for entry in entries}
        if len(names) != len(entries):
            sys.exit("Cannot inspect Web runtime: duplicate archive names")
        scope = [entry for entry in entries if not entry.is_dir()
                 and entry.filename.startswith("web/")
                 and entry.filename.lower().endswith(RUNTIME_SUFFIXES)]
        if not any(entry.filename == "web/index.html" for entry in scope) or not any(
            entry.filename.lower().endswith(".js") for entry in scope
        ):
            sys.exit("Cannot inspect Web runtime: expected Web HTML and JS members")
        if sum(entry.file_size for entry in scope) > MAX_RUNTIME:
            sys.exit("Cannot inspect Web runtime: total scan size limit exceeded")
        if any(entry.file_size > MAX_MEMBER for entry in scope):
            sys.exit("Cannot inspect Web runtime: runtime member exceeds scan size limit")
        hits = []
        for entry in scope:
            data = archive.read(entry)
            hits.extend((entry.filename, label) for label, pattern in MARKERS.items() if pattern.search(data))
except (BadZipFile, OSError, EOFError, NotImplementedError, RuntimeError):
    sys.exit("Cannot inspect Web artifact archive: missing, unreadable or invalid")
if hits:
    sys.exit("Known legacy transport remains:\n" + "\n".join(f"{path}: {label}" for path, label in hits))
print(f"No configured legacy transport markers in {len(scope)} Web runtime files")

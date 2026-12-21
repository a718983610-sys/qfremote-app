"""Inspect an actual candidate APK for known legacy transport payload."""
import re
import sys
from zipfile import ZipFile

# Compare known byte markers in candidate runtime members; not a dependency proof.
markers = (b"inappwebview", b"meshcentral", b"/console-engine", b"control.ashx",
           b"/api/device/resolve", b"/api/device/presence", b"/lock/devices")
encodings = {mark: tuple(mark.decode("ascii").encode(codec)
                         for codec in ("ascii", "utf-16le", "utf-16be"))
             for mark in markers}
runtime_suffixes = (".so", ".js", ".mjs", ".html", ".htm", ".xhtml", ".css",
                    ".xml", ".svg", ".bin", ".json", ".snapshot", ".arsc")

with ZipFile(sys.argv[1]) as archive:
    files = archive.infolist()
    names = {f.filename for f in files}
    if (len(files) != len(names) or "AndroidManifest.xml" not in names or "classes.dex" not in names
            or any(f.file_size > 256 * 1024 * 1024 for f in files)
            or sum(f.file_size for f in files) > 768 * 1024 * 1024):
        sys.exit("Unexpected or excessive APK members")
    hits = []
    for entry in files:
        name = entry.filename
        normalized = name.lower()
        found = {s for s in markers if s in normalized.encode()}
        if re.fullmatch(r"classes\d*\.dex", normalized) or normalized.endswith(runtime_suffixes):
            data = archive.read(entry).lower()
            found.update(mark for mark, variants in encodings.items()
                         if any(encoded in data for encoded in variants))
        if found:
            hits.append(f"{name}: "+", ".join(s.decode() for s in sorted(found)))
if hits:
    sys.exit("Known legacy payload remains:\n"+"\n".join(hits))
print("APK has no configured legacy transport markers (not an installation or signing check)")

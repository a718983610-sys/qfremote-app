"""Inspect an actual candidate APK for known legacy transport payload."""
import re
import sys
from zipfile import ZipFile

markers = (b"inappwebview", b"meshcentral", b"/console-engine", b"control.ashx")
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
        normalized = name.lower().encode()
        found = {s for s in markers if s in normalized}
        if re.fullmatch(r"classes\d*\.dex",name) or name.endswith((".so",".js",".xml",".bin",".json",".snapshot")):
            data = archive.read(entry).lower()
            found.update(s for s in markers if s in data or s.decode().encode("utf-16le") in data)
        if found:
            hits.append(f"{name}: "+", ".join(s.decode() for s in sorted(found)))
if hits:
    sys.exit("Known legacy payload remains:\n"+"\n".join(hits))
print("APK has no configured legacy transport markers (not an installation or signing check)")

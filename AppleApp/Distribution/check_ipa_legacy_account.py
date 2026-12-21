"""Reject known retired web-account/engine markers in an Apple iPhoneOS archive."""
import plistlib
import re
import stat
import unicodedata
import sys
from zipfile import ZipFile

markers = ("qf-login", "x-qf-login-result", "/console-engine", "control.ashx", "meshcentral")
marker_bytes = {mark: tuple(mark.encode(codec) for codec in ("ascii", "utf-16le", "utf-16be"))
                for mark in markers}
with ZipFile(sys.argv[1]) as z:
    entries = z.infolist()
    names = {e.filename for e in entries}
    if (len(names) != len(entries) or any(e.file_size > 128 * 1024 * 1024 for e in entries)
            or sum(e.file_size for e in entries) > 384 * 1024 * 1024 or z.testzip() is not None):
        sys.exit("Unexpected IPA archive members or CRC")
    plists = [n for n in names if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", n)]
    if len(plists) != 1:
        sys.exit("Expected one iPhoneOS application")
    main = plists[0]
    app = main.rsplit("/", 1)[0]+"/"
    normalized = {}
    for entry in entries:
        name = entry.filename
        canonical = unicodedata.normalize("NFC", name.rstrip("/")).casefold()
        mode = stat.S_IFMT(entry.external_attr >> 16)
        expected_mode = stat.S_IFDIR if entry.is_dir() else stat.S_IFREG
        if (canonical in normalized or "\\" in name or
                any(piece in {"", ".", ".."} for piece in name.rstrip("/").split("/")) or
                not (name == "Payload/" or name.startswith(app)) or
                mode not in {0, expected_mode}):
            sys.exit("Unexpected device IPA member outside the regular application payload")
        relative = name[len(app):].rstrip("/") if name.startswith(app) else ""
        if relative and any(piece.casefold().endswith((".app", ".appex"))
                            for piece in relative.split("/")):
            sys.exit("Unexpected nested Apple application or extension")
        normalized[canonical] = entry.is_dir()
    for member in normalized:
        parts = member.split("/")
        if any(normalized.get("/".join(parts[:index])) is False for index in range(1, len(parts))):
            sys.exit("Unexpected file used as an IPA directory")
    p = plistlib.loads(z.read(main))
    if not isinstance(p, dict):
        sys.exit("Invalid device application property list")
    exe = p.get("CFBundleExecutable")
    if not isinstance(exe, str) or not re.fullmatch(r"[A-Za-z0-9_.+-]+", exe) or exe in {".", ".."} or p.get("QFRProductSessionContract") != "qfr.product-session.v1":
        sys.exit("Expected an explicitly assembled QFCore application")
    executable = main.rsplit("/", 1)[0]+"/"+exe
    if (executable not in names or z.getinfo(executable).file_size == 0
            or p.get("CFBundleSupportedPlatforms") != ["iPhoneOS"]):
        sys.exit("Invalid Apple device app payload")
    hits = []
    for n in sorted(names):
        if not n.startswith("Payload/") or n.endswith("/"):
            continue
        data = z.read(n).lower()
        found = [mark for mark, encodings in marker_bytes.items()
                 if mark in n.lower() or any(encoded in data for encoded in encodings)]
        if found:
            hits.append(f"{n}: {', '.join(found)}")
if hits:
    sys.exit("Known legacy Apple account/engine markers remain:\n"+"\n".join(hits))
print("One regular device application, no known legacy Apple account/engine markers in its IPA payload; this is not native login verification.")

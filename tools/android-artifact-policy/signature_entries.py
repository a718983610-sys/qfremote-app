"""Conservative v1 signature inventory for a verified-unsigned CI artifact."""
import re

ROOT = "META-INF/"
# One known non-signing resource: versioned OSGi extender metadata.
OSGI = re.compile(r"versions/(?:9|[1-9][0-9]+)/OSGI-INF/MANIFEST[.]MF", re.ASCII)

def forbidden_entries(entries):
    rejected = []
    for name in entries:
        # UTF-8 ZIP names are case-sensitive. Signature marker checks are not.
        # Refuse ambiguous META-INF separators rather than normalizing into a pass.
        canonical = name.replace(chr(92), "/")
        if not canonical.upper().startswith(ROOT):
            continue
        tail = canonical[len(ROOT):]
        if canonical != name or any(p in (".", "..", "") for p in tail.rstrip("/").split("/") if tail.rstrip("/")):
            rejected.append(name)
            continue
        base = tail.rsplit("/", 1)[-1].upper()
        marker = base.startswith("SIG-") or base.endswith((".SF", ".RSA", ".DSA", ".EC", ".MF"))
        if marker and not OSGI.fullmatch(tail):
            rejected.append(name)
    return rejected

if __name__ == "__main__":
    negative = ["META-INF/MANIFEST.MF", "META-INF/CERT.SF", "META-INF/A.RSA",
                "META-INF/A.DSA", "META-INF/A.EC", "META-INF/SIG-MARK",
                "meta-inf/cErT.sF", "META-INF/OTHER.MF",
                "META-INF/x/MANIFEST.MF", "META-INF/versions/9/OSGI-INF/CERT.SF",
                "META-INF/versions/8/OSGI-INF/MANIFEST.MF",
                "META-INF/versions/09/OSGI-INF/MANIFEST.MF", "META-INF/versions/12/other/MANIFEST.MF",
                "META-INF/versions/12/OSGI-INF/MANIFEST.MF.SF"]
    positive = ["META-INF/versions/9/OSGI-INF/MANIFEST.MF",
                "META-INF/versions/11/OSGI-INF/MANIFEST.MF", "META-INF/NOTICE",
                "META-INF/services/demo.Service", "META-INF/", "classes.dex", "AndroidManifest.xml"]
    for value in negative: assert forbidden_entries([value]) == [value], value
    for value in positive: assert forbidden_entries([value]) == [], value
    assert forbidden_entries([positive[0], negative[1]]) == [negative[1]]
    print(f"{len(negative) + len(positive) + 1} metadata checks passed")

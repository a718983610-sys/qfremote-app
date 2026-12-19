#!/usr/bin/env python3
"""Read one actual iOS device archive package. No signing and no network."""
from pathlib import Path
import hashlib
import json
import plistlib
import re
import sys
import zipfile

from check_apple_version import ROOT, verify

if len(sys.argv) not in (4, 5) or (len(sys.argv) == 5 and sys.argv[4] != "--require-product-session-v1"):
    raise SystemExit("usage: measure_unsigned_ipa.py IPA OUTPUT SOURCE_SHA [--require-product-session-v1]")
require_product_session = len(sys.argv) == 5
ipa, output = map(Path, sys.argv[1:3])
blob = ipa.read_bytes()
with zipfile.ZipFile(ipa) as z:
    members = z.namelist()
    if z.testzip() is not None or len(set(members)) != len(members):
        raise ValueError("IPA must have valid CRC and unique entries")
    paths = [name for name in members if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)]
    if len(paths) != 1:
        raise ValueError("one top-level device application required")
    plist_path = paths[0]
    bundle = plist_path.removesuffix("Info.plist")
    raw = z.read(plist_path)
    p = plistlib.loads(raw)
    if require_product_session and p.get("QFRProductSessionContract") != "qfr.product-session.v1":
        raise ValueError("IPA is not the explicit qfr.product-session.v1 candidate; no candidate receipt written")
    if "iPhoneOS" not in p.get("CFBundleSupportedPlatforms", []):
        raise ValueError("simulator content is not an iPhone device IPA candidate")
    exe = p.get("CFBundleExecutable")
    if not isinstance(exe, str) or "/" in exe or bundle + exe not in members:
        raise ValueError("executable does not match Info.plist")
    if any(n == bundle + "embedded.mobileprovision" or n.startswith(bundle + "_CodeSignature/") for n in members):
        raise ValueError("packaging lane must not include a provision or bundle signature")
    if sorted(p.get("UIDeviceFamily", [])) != [1, 2]:
        raise ValueError("iPhone and iPad device families not both present")
    for key in ("CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"):
        if not isinstance(p.get(key), str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", p[key]):
            raise ValueError(f"missing or malformed product field: {key}")
expected = verify(ROOT)
if (p["CFBundleShortVersionString"], p["CFBundleVersion"]) != expected:
    raise ValueError(f"IPA version/build does not match this source checkout: expected {expected}")
output.mkdir(parents=True, exist_ok=True)
field_map = {
    "plistPath": plist_path, "versionKey": "CFBundleShortVersionString", "minimumSystemKey": "MinimumOSVersion",
    "sourceReference": "APPLE-P8 producer: actual archived top-level iPhoneOS app Info.plist",
}
metadata = {
    "fileName": ipa.name, "sizeBytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest(),
    "version": p["CFBundleShortVersionString"], "buildNumber": p["CFBundleVersion"],
    "minimumSystem": p["MinimumOSVersion"], "supportedDevices": ["iPhone", "iPad"],
    "infoPlistSHA256": hashlib.sha256(raw).hexdigest(),
    "classification": "UNSIGNED_VALIDATION_CANDIDATE",
    "altStoreDeviceRecognition": "NOT_RUN", "published": False, "gitCommit": sys.argv[3]
}
if require_product_session:
    metadata.update(
        classification="UNSIGNED_PRODUCT_SESSION_BOUNDARY_CANDIDATE",
        sessionContract=p["QFRProductSessionContract"],
        # Legacy conservative status is retained for prior receipt readers.
        productGateway="NOT_IMPLEMENTED",
        productGatewayEvidence="NOT_MEASURED_BY_ARCHIVE_CHECK",
        nativeAuthorityEvidence="NOT_MEASURED_BY_ARCHIVE_CHECK"
    )
for filename, data in (("producer-field-map.json", field_map), ("ipa-metadata.json", metadata)):
    with (output / filename).open("x", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

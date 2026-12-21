#!/usr/bin/env python3
"""Read one actual iOS device archive package. No signing and no network."""
from pathlib import Path
import argparse
import hashlib
from io import BytesIO
import json
import plistlib
import re
import subprocess
import zipfile

from check_apple_version import ROOT, verify
from check_ipa_legacy_account import check_product_archive

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("ipa", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("source_sha")
parser.add_argument("--require-product-session-v1", action="store_true")
parser.add_argument("--verify-checkout", action="store_true",
                    help="Require the archived marker and this checkout to match SOURCE_SHA.")
args = parser.parse_args()
ipa, output = args.ipa, args.output
require_product_session = args.require_product_session_v1
if args.verify_checkout:
    if not re.fullmatch(r"[0-9a-f]{40}", args.source_sha):
        raise ValueError("expected full source commit")
    try:
        head = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD^{commit}"],
                                       cwd=ROOT, stderr=subprocess.PIPE, timeout=12).decode("ascii").strip()
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise ValueError("cannot verify checkout HEAD") from exc
    if head != args.source_sha:
        raise ValueError("expected source commit does not match checkout HEAD")
blob = ipa.read_bytes()
# Use the same snapshot for validation and the published byte digest.
with zipfile.ZipFile(BytesIO(blob)) as z:
    members = z.namelist()
    if require_product_session:
        plist_path, p = check_product_archive(z)
        raw = z.read(plist_path)
    else:
        if z.testzip() is not None or len(set(members)) != len(members):
            raise ValueError("IPA must have valid CRC and unique entries")
        paths = [name for name in members if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)]
        if len(paths) != 1:
            raise ValueError("one top-level device application required")
        plist_path = paths[0]
        raw = z.read(plist_path)
        p = plistlib.loads(raw)
    bundle = plist_path.removesuffix("Info.plist")
    if args.verify_checkout and p.get("QFRSourceRevision") != args.source_sha:
        raise ValueError("archived source marker is missing or differs from checkout HEAD")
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
    "altStoreDeviceRecognition": "NOT_RUN", "published": False, "gitCommit": args.source_sha,
    "sourceRevisionEvidence": ("CHECKOUT_AND_EMBEDDED_MARKER_MATCH" if args.verify_checkout
                               else "SOURCE_LABEL_ONLY")
}
if args.verify_checkout:
    metadata["embeddedSourceRevision"] = p["QFRSourceRevision"]
if require_product_session:
    metadata.update(
        classification="UNSIGNED_PRODUCT_SESSION_BOUNDARY_CANDIDATE",
        sessionContract=p["QFRProductSessionContract"],
        legacyArchiveEvidence="NO_KNOWN_MARKERS_IN_MEASURED_IPA",
        # Legacy conservative status is retained for prior receipt readers.
        productGateway="NOT_IMPLEMENTED",
        productGatewayEvidence="NOT_MEASURED_BY_ARCHIVE_CHECK",
        nativeAuthorityEvidence="NOT_MEASURED_BY_ARCHIVE_CHECK"
    )
for filename, data in (("producer-field-map.json", field_map), ("ipa-metadata.json", metadata)):
    with (output / filename).open("x", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

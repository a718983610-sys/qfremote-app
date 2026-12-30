"""Read-only manifest verification. No candidate code is executed.

Original manifest uses tree/ and tests/ roots. The integrated candidate moved
tree/ to the repository root and tests/ under ops/integrate-20261230/tests/.
A mismatch is evidence requiring reconciliation, never an automatic correction.
"""
import collections
import hashlib
import re
import subprocess
import sys
import unittest
from pathlib import PurePosixPath

MANIFEST = "ops/integrate-20261230/MANIFEST.sha256"
BASE = "d779f9161ad60eab1374f5324e039a1414f31832"
FIXED_MANIFEST_BLOB = "9465c7e7645ecd2119d34ce8fad52d5fbe470d9b"
FIXED_LICENSE_BLOB = "fa0cb8d6d1d9529531f52f2e0ed2ff1399b1cc37"
LINE = re.compile(r"([0-9a-f]{64})  ([^\r\n]+)\Z")
HEX = re.compile(r"[0-9a-f]{40}\Z")

def git(*args):
    return subprocess.run(["git", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout

def mapped(p):
    if not p or "\\" in p or any(ord(c) < 32 or ord(c) == 127 for c in p):
        raise ValueError("invalid path")
    raw = p.split("/")
    if any(x in ("", ".", "..") for x in raw) or PurePosixPath(p).is_absolute():
        raise ValueError("invalid path components")
    if raw[0] == "tree" and len(raw) > 2 and raw[1] in (
        "android-app", "guard44-tests", "host-launcher", "server", "website", "windows"
    ):
        return "/".join(raw[1:])
    if raw[0] == "tests" and len(raw) == 2:
        return "ops/integrate-20261230/" + p
    raise ValueError("unknown manifest root")

def read_entries(text):
    seen = set()
    for line in text.splitlines():
        match = LINE.fullmatch(line)
        if not match:
            raise ValueError("malformed manifest line")
        expected, source = match.groups()
        destination = mapped(source)
        if destination in seen:
            raise ValueError("duplicate mapped path")
        seen.add(destination)
        yield expected, source, destination

def classify(expected, data):
    digest = hashlib.sha256(data).hexdigest()
    if data.startswith(b"version https://git-lfs.github.com/spec/v1\n"):
        return "LFS_POINTER_ONLY", digest
    return ("MATCH" if expected == digest else "MISMATCH"), digest

def main():
    head = git("rev-parse", "HEAD").decode().strip()
    if not HEX.fullmatch(head):
        raise ValueError("invalid HEAD")
    manifest_blob = git("rev-parse", f"{head}:{MANIFEST}").decode().strip()
    license_blob = git("rev-parse", f"{head}:server/ext/license-core.js").decode().strip()
    if manifest_blob != FIXED_MANIFEST_BLOB or license_blob != FIXED_LICENSE_BLOB:
        raise ValueError("fixed manifest or license identity changed")
    raw = git("cat-file", "blob", f"{head}:{MANIFEST}")
    entries = list(read_entries(raw.decode("utf-8")))
    if len(entries) != 350:
        raise ValueError("unexpected manifest row count")
    print(f"HEAD={head} BASE_REFERENCE={BASE}")
    print(f"MANIFEST_BLOB={manifest_blob} LICENSE_BLOB={license_blob}")
    counts = collections.Counter()
    by_root = collections.defaultdict(collections.Counter)
    for expected, source, destination in entries:
        root = source.split("/")[1] if source.startswith("tree/") else "tests"
        try:
            data = git("cat-file", "blob", f"{head}:{destination}")
        except subprocess.CalledProcessError:
            status, actual = "MISSING_OR_NOT_BLOB", "-"
        else:
            status, actual = classify(expected, data)
        counts[status] += 1
        by_root[root][status] += 1
        print(f"{status}\t{source}\t{destination}\t{expected}\t{actual}")
    for root, summary in sorted(by_root.items()):
        print(f"ROOT {root}: {dict(sorted(summary.items()))}")
    print(f"TOTAL {len(entries)}: {dict(sorted(counts.items()))}")
    print("Byte identity only; not runtime, distribution, 521 signoff, or formal acceptance.")
    return 0 if counts["MATCH"] == len(entries) else 1

class VerifierTests(unittest.TestCase):
    def test_map(self):
        self.assertEqual(mapped("tree/website/index.html"), "website/index.html")
        self.assertEqual(mapped("tests/test-foo.cjs"), "ops/integrate-20261230/tests/test-foo.cjs")
    def test_invalid_path(self):
        for p in ("tree/server/../x", "/etc/passwd", "tree/server//x", "unknown/x"):
            with self.assertRaises(ValueError):
                mapped(p)
    def test_duplicate(self):
        x = "a"*64 + "  tree/website/x"
        with self.assertRaises(ValueError):
            list(read_entries(x + "\n" + x))
    def test_bad_digest(self):
        with self.assertRaises(ValueError):
            list(read_entries("wrong  tree/website/x"))
    def test_hash_identity(self):
        expected = hashlib.sha256(b"hello").hexdigest()
        self.assertEqual(classify(expected, b"hello")[0], "MATCH")
        self.assertEqual(classify(expected, b"hello\n")[0], "MISMATCH")
    def test_lfs_not_payload(self):
        data = b"version https://git-lfs.github.com/spec/v1\n"
        self.assertEqual(classify(hashlib.sha256(data).hexdigest(), data)[0], "LFS_POINTER_ONLY")

if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        unittest.main(argv=[sys.argv[0]], verbosity=2)
    else:
        sys.exit(main())

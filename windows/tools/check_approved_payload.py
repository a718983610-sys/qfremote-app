#!/usr/bin/env python3
"""Offline, read-only Windows payload comparison (Linux verifier; Python 3.9+).
Does not supply approval, regenerate either BOM or execute the candidate.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import unicodedata


class Rejected(ValueError):
    pass


def need(test, why):
    if not test:
        raise Rejected(why)


def exact_fields(obj, names):
    need(type(obj) is dict and obj.keys() == set(names.split()), "unexpected/missing JSON fields")


def unique_pairs(pairs):
    result = {}
    for k, v in pairs:
        need(k not in result, "duplicate JSON key")
        result[k] = v
    return result


def fullhex(value, n):
    return type(value) is str and re.fullmatch("[0-9a-f]{%d}" % n, value) is not None


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def checked_path(value):
    need(type(value) is str and value and value == unicodedata.normalize("NFC", value),
         "empty or noncanonical member path")
    parts = value.split("/")
    for part in parts:
        need(part not in ("", ".", "..") and not part.endswith((" ", ".")),
             "unsafe member component")
        need(not any(c in '<>:"\\|?*' or unicodedata.category(c).startswith("C") for c in part),
             "unsafe member character")
        base = part.split(".", 1)[0].rstrip(" ").upper()
        need(base not in ("CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$") and
             not re.fullmatch(r"(?:COM|LPT)[1-9¹²³]", base), "reserved Windows component")
    need(len(parts) <= 128, "too many path components")
    return value


def snapshot(st):
    return (st.st_dev, st.st_ino, st.st_mode, st.st_size, st.st_nlink,
            st.st_mtime_ns, st.st_ctime_ns)


def path_arg(raw):
    p = Path(os.path.abspath(raw))
    need(p == p.resolve(strict=True), "use real paths, not symlinked inputs")
    return p


def inside(path, parent):
    return path == parent or parent in path.parents


def open_absolute(path, flags):
    # Open every parent by directory descriptor; a renamed or symlinked parent
    # must not silently redirect the final read.
    parent = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            child = os.open(part, DIR, dir_fd=parent)
            os.close(parent)
            parent = child
        return os.open(path.name, flags, dir_fd=parent)
    finally:
        os.close(parent)


DIR = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_DIRECTORY", 0)
FILE = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | os.O_NONBLOCK


def metadata(path):
    with os.fdopen(open_absolute(path, FILE), "rb") as f:
        s = os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "metadata not a single regular file")
        need(0 < s.st_size <= 16 * 1024 * 1024, "invalid metadata size")
        raw = f.read(s.st_size + 1)
        need(len(raw) == s.st_size and snapshot(s) == snapshot(os.fstat(f.fileno())),
             "metadata changed during read")
        return raw


def git(repo, *args):
    # No remote operations, replacements, environment-selected object directory
    # or worktree, global configs, hooks or lazy/promisor object fetches.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1", GIT_CONFIG_NOSYSTEM="1",
               GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="")
    r = subprocess.run(["git", "-C", str(repo), "--no-replace-objects",
                        "-c", "core.hooksPath=/dev/null", *args], env=env, capture_output=True,
                       check=False, timeout=30)
    need(r.returncode == 0, "Git identity unavailable locally")
    return r.stdout


def read_bytes_of_expected(fd, name, st, entry):
    size, target = entry
    need(size == st.st_size, "size mismatch: " + name)
    d = hashlib.sha256()
    with os.fdopen(os.open(name.rsplit("/", 1)[-1], FILE, dir_fd=fd), "rb") as f:
        need(snapshot(os.fstat(f.fileno())) == snapshot(st), "member changed before read")
        total = 0
        while True:
            buf = f.read(1024 * 1024)
            if not buf:
                break
            total += len(buf)
            need(total <= size, "member grew during read")
            d.update(buf)
        need(total == size and snapshot(os.fstat(f.fileno())) == snapshot(st), "member changed")
    need(d.hexdigest() == target, "SHA-256 mismatch: " + name)


def check(args):
    need(os.name == "posix" and hasattr(os, "O_DIRECTORY") and hasattr(os, "O_NOFOLLOW")
         and os.open in os.supports_dir_fd, "requires Linux/POSIX descriptor-based reads")
    need(fullhex(args.commit, 40) and fullhex(args.receipt_sha256, 64), "invalid external pin")
    root, repo, receipt, bom = map(path_arg, [args.payload, args.repo, args.receipt, args.manifest])
    need(root.is_dir() and repo.is_dir() and root != Path("/"), "invalid root")
    gitstore = Path(os.fsdecode(git(repo, "rev-parse", "--absolute-git-dir").strip())).resolve()
    gitcommon = Path(os.fsdecode(git(repo, "rev-parse", "--path-format=absolute",
                                     "--git-common-dir").strip())).resolve()
    workroot = (gitstore if git(repo, "rev-parse", "--is-bare-repository").strip() == b"true"
                else Path(os.fsdecode(git(repo, "rev-parse", "--show-toplevel").strip())).resolve())
    need(receipt != bom and all(not inside(x, y) for x in (receipt, bom)
                                 for y in (root, gitstore, gitcommon, workroot)),
         "approval and BOM must be distinct and outside payload and candidate repository")
    raw = metadata(receipt)
    need(digest(raw) == args.receipt_sha256, "external receipt pin mismatch")
    a = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_pairs)
    exact_fields(a, "schema repository decision review_id commit tree manifest_sha256")
    need(a["schema"] == "qfr.payload-review.v1" and a["repository"] == "a718983610-sys/qfremote-app"
         and a["decision"] == "ACCEPTED_BOM", "wrong profile, repository or decision")
    need(type(a["review_id"]) is str and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", a["review_id"]),
         "invalid review ID")
    need(a["commit"] == args.commit and fullhex(a["tree"], 40) and fullhex(a["manifest_sha256"], 64),
         "approval identity mismatch")
    need(git(repo, "cat-file", "-t", args.commit).strip() == b"commit", "not a Git commit")
    commit = git(repo, "cat-file", "commit", args.commit)
    # Do not trust a replaced object or a tree-equivalent sibling commit.
    object_id = hashlib.sha1(b"commit " + str(len(commit)).encode() + b"\0" + commit).hexdigest()
    need(object_id == args.commit and commit.split(b"\n", 1)[0] == b"tree " + a["tree"].encode(),
         "fixed commit/tree mismatch")
    need(git(repo, "cat-file", "-t", a["tree"]).strip() == b"tree", "missing Git tree")
    tree = git(repo, "cat-file", "tree", a["tree"])
    need(hashlib.sha1(b"tree " + str(len(tree)).encode() + b"\0" + tree).hexdigest() == a["tree"],
         "Git tree object contents mismatch")
    raw = metadata(bom)
    need(digest(raw) == a["manifest_sha256"], "BOM bytes not approved by pinned receipt")
    b = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_pairs)
    exact_fields(b, "schema commit tree files")
    need(b["schema"] == "qfr.payload-files.v1" and b["commit"] == args.commit
         and b["tree"] == a["tree"], "BOM identity mismatch")
    rows = b["files"]
    need(type(rows) is list and 0 < len(rows) <= 100000, "invalid BOM file count")
    expected, dirs, names = {}, set(), {}
    for row in rows:
        exact_fields(row, "path bytes sha256")
        n = checked_path(row["path"])
        need(n not in expected, "duplicate manifest path")
        need(type(row["bytes"]) is int and 0 <= row["bytes"] <= (1 << 63)-1
             and fullhex(row["sha256"], 64), "invalid BOM size or hash")
        expected[n] = (row["bytes"], row["sha256"])
        parts = n.split("/")
        for i in range(1, len(parts)+1):
            part = "/".join(parts[:i])
            old = names.setdefault(part.casefold(), part)
            need(old == part, "case alias in BOM")
            if i < len(parts):
                dirs.add(part)
    need(not dirs.intersection(expected), "file-directory collision in BOM")
    seen = set()
    def visit(fd, prefix, device):
        initial = os.fstat(fd)
        need(initial.st_dev == device, "filesystem boundary in payload")
        for leaf in sorted(os.listdir(fd)):
            n = checked_path(prefix + leaf)
            s = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(s.st_mode):
                need(n in dirs, "unexpected directory: " + n)
                child = os.open(leaf, DIR, dir_fd=fd)
                try:
                    need(snapshot(os.fstat(child)) == snapshot(s), "directory changed")
                    visit(child, n + "/", device)
                finally:
                    os.close(child)
            else:
                need(n in expected, "unexpected member: " + n)
                need(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_dev == device,
                     "linked, special or cross-device member: " + n)
                read_bytes_of_expected(fd, n, s, expected[n])
                seen.add(n)
        need(snapshot(initial) == snapshot(os.fstat(fd)), "directory changed during check")
    rootfd = open_absolute(root, DIR)
    try:
        visit(rootfd, "", os.fstat(rootfd).st_dev)
    finally:
        os.close(rootfd)
    need(seen == set(expected), "missing member(s): " + ", ".join(sorted(set(expected)-seen)[:5]))
    return {"result":"MATCH_PINNED_BOM", "commit":args.commit, "tree":a["tree"],
            "receipt_sha256":args.receipt_sha256, "manifest_sha256":a["manifest_sha256"],
            "files":len(seen), "bytes":sum(size for size, _ in expected.values()),
            "scope":"artifact bytes only; not a signature, build attestation, release or product test"}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for x in ["repo", "commit", "payload", "receipt", "receipt-sha256", "manifest"]:
        p.add_argument("--" + x, required=True)
    try:
        print(json.dumps(check(p.parse_args()), ensure_ascii=True, sort_keys=True))
    except (ValueError, TypeError, OSError, subprocess.TimeoutExpired, RuntimeError) as e:
        print(json.dumps({"result":"REJECT", "reason":str(e)[:512]}, ensure_ascii=True))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

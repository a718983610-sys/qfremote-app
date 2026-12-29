#!/usr/bin/env python3
"""Reproduce parent-red, standalone-pick and rollback checks in a private worktree."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--base", default="886c7bd89224dfbdf2e7e8775350e16af2ccb439")
parser.add_argument("--head", default="HEAD")
parser.add_argument("--output")
parser.add_argument("--rollback-tests", action="store_true")
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
out = Path(args.output).resolve() if args.output else Path(tempfile.mkdtemp(prefix="qfr-delete-evidence-"))
out.mkdir(parents=True, exist_ok=True)
tree = out / "worktree"
env = dict(os.environ)
# Resolve dependencies already installed in the original checkout. No install or
# network operation is performed by this verifier.
env["NODE_PATH"] = os.pathsep.join(filter(None, [
    str(root / "server/friends/chat/node_modules"), env.get("NODE_PATH", "")
]))
env["TMPDIR"] = str(out / "tmp")
Path(env["TMPDIR"]).mkdir(exist_ok=True)
def run(*cmd, cwd=root, check=True):
    p = subprocess.run(cmd, cwd=cwd, env=env, text=True,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if check and p.returncode:
        raise RuntimeError(p.stdout)
    return p
def git(*cmd, cwd=root):
    return run("git", *cmd, cwd=cwd).stdout.strip()
base, head = git("rev-parse", args.base), git("rev-parse", args.head)
run("git", "merge-base", "--is-ancestor", base, head)
rows = []
created = False
dependency_link = tree / "server/friends/chat/node_modules"
try:
    run("git", "worktree", "add", "--detach", str(tree), base)
    created = True
    # chat-server also loads the browser distribution by its filesystem path.
    # NODE_PATH alone is insufficient for that existing loader.
    dependencies = root / "server/friends/chat/node_modules"
    if not dependencies.is_dir():
        raise RuntimeError("Install server/friends/chat dependencies before verification")
    dependency_link.symlink_to(dependencies.resolve(), target_is_directory=True)
    for rev in git("rev-list", "--reverse", base + ".." + head).splitlines():
        changed = git("diff", "--name-only", rev + "^", rev).splitlines()
        tests = [f for f in changed if re.fullmatch(r"server/.*test-deletion-.*\.cjs", f)]
        if not tests:
            continue
        name = Path(tests[0]).stem.removeprefix("test-deletion-")
        row = {"rev": rev, "name": name, "tests": tests}
        def test_run(mode, files):
            p = run("node", "--test", "--test-reporter=tap", "--test-timeout=30000", *files, cwd=tree, check=False)
            (out / (name + "-" + mode + ".tap")).write_text(p.stdout)
            counts = {k: int(v) for k, v in re.findall(
                r"^# (tests|pass|fail|cancelled|skipped|todo) (\d+)", p.stdout, re.M)}
            counts["exit"] = p.returncode
            counts["sha256"] = hashlib.sha256(p.stdout.encode()).hexdigest()
            row[mode] = counts
            return counts
        for mode, target in [("red-parent", rev + "^"), ("pick", base), ("revert", head)]:
            if git("status", "--porcelain", "--untracked-files=no", cwd=tree):
                raise RuntimeError("Private worktree is unexpectedly dirty")
            run("git", "switch", "--detach", target, cwd=tree)
            if mode == "red-parent":
                run("git", "restore", "--source=" + rev, "--staged", "--worktree", "--", *tests, cwd=tree)
                try:
                    c = test_run(mode, tests)
                    row["red_verified"] = c.get("fail", 0) > 0 and c["exit"] != 0 and c.get("cancelled", 0) == 0
                finally:
                    run("git", "restore", "--source=HEAD", "--staged", "--worktree", "--", *tests, cwd=tree)
                continue
            cmd = "cherry-pick" if mode == "pick" else "revert"
            p = run("git", cmd, "--no-edit", rev, cwd=tree, check=False)
            (out / (name + "-" + mode + ".txt")).write_text(p.stdout)
            row[mode] = p.returncode == 0
            if p.returncode:
                run("git", cmd, "--abort", cwd=tree)
                continue
            if mode == "pick":
                c = test_run("green-pick", tests)
                row["green_verified"] = c["exit"] == 0 and c.get("fail", 0) == 0 and c.get("cancelled", 0) == 0
            elif args.rollback_tests:
                surviving = sorted(str(p.relative_to(tree)) for p in (tree / "server/ext").glob("test-deletion-*.cjs"))
                c = test_run("rollback-tests", surviving)
                row["rollback_verified"] = c["exit"] == 0 and c.get("fail", 0) == 0 and c.get("cancelled", 0) == 0
        rows.append(row)
        (out / "commits.json").write_text(json.dumps(
            {"base": base, "head": head, "commits": rows}, ensure_ascii=False, indent=2) + "\n")
        print(name, {k: row.get(k) for k in ["red_verified", "green_verified", "revert", "rollback_verified"]}, flush=True)
finally:
    if created:
        # Abort an interrupted git operation before removing our own worktree.
        for op in ["cherry-pick", "revert"]:
            run("git", op, "--abort", cwd=tree, check=False)
        if dependency_link.is_symlink():
            dependency_link.unlink()
        run("git", "worktree", "remove", str(tree))
required = ["red_verified", "green_verified", "pick", "revert"]
if args.rollback_tests:
    required.append("rollback_verified")
if not rows or any(not all(r.get(k) is True for k in required) for r in rows):
    raise SystemExit(1)
print("Verified", len(rows), "independent fixes. Evidence saved in", out)

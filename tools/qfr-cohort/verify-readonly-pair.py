"""Offline receiving check; no extraction, network, authority, or startup."""
import argparse
from hashlib import sha256
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
from zipfile import BadZipFile, ZipFile

def require(ok, problem):
    if not ok:
        raise ValueError(problem)

def sha(data):
    return sha256(data).hexdigest()

def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.PIPE)

def committed(repo, commit, name):
    return git(repo, "cat-file", "blob", f"{commit}:{name}")

def open_checked(path, expected):
    with path.open("rb") as f:
        raw = f.read(16 * 1024 * 1024 + 1)
    require(len(raw) <= 16 * 1024 * 1024 and sha(raw) == expected, f"{path.name}: outer SHA mismatch or archive too large")
    z = ZipFile(io.BytesIO(raw))
    seen, files = set(), set()
    for entry in z.infolist():
        n = entry.filename
        require(n and n not in seen and "\\" not in n and not any(ord(c)<32 for c in n)
                and not PurePosixPath(n).is_absolute()
                and all(p not in ("", ".", "..") for p in n.removesuffix("/").split("/"))
                and not stat.S_ISLNK(entry.external_attr >> 16),
                f"{path.name}: invalid or duplicate archive member")
        seen.add(n)
        if not entry.is_dir():
            files.add(n)
    require(len(seen) <= 128 and sum(e.file_size for e in z.infolist()) <= 32 * 1024 * 1024,
            f"{path.name}: archive contents exceed limits")
    require(z.testzip() is None, f"{path.name}: CRC mismatch")
    listed = set()
    for line in z.read("MANIFEST.sha256").decode().splitlines():
        m = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(m, f"{path.name}: invalid manifest entry")
        digest, name = m.groups()
        name = name.removeprefix("./")
        require(name not in listed and name in files - {"MANIFEST.sha256"} and sha(z.read(name)) == digest,
                f"{path.name}: missing, duplicate, or changed manifest member")
        listed.add(name)
    require(listed == files - {"MANIFEST.sha256"}, f"{path.name}: incomplete manifest")
    return z, files

def verify(a):
    require(re.fullmatch(r"[0-9a-f]{40}", a.commit), "expected full approved commit")
    for digest in (a.web_sha, a.server_sha):
        require(re.fullmatch(r"[0-9a-f]{64}", digest), "expected complete archive SHA-256")
    require(git(a.repo, "rev-parse", "--verify", a.commit+"^{commit}").decode().strip() == a.commit,
            "expected commit not in receiving repository")
    tree = git(a.repo, "rev-parse", "--verify", a.commit+"^{tree}").decode().strip()
    web, wf = open_checked(a.web, a.web_sha)
    server, sf = open_checked(a.server, a.server_sha)
    with web, server:
        meta = json.loads(web.read("BUILD-COHORT.json"))
        require(meta == {"revision":a.commit,"version":"3.0.0","build":30000,"role":"readonly-lab-static"},
                "web: revision/version/role mismatch")
        require(server.read("COMMIT.txt") == (a.commit+"\n").encode(), "server: revision mismatch")
        require(server.read("TREE.txt") == (tree+"\n").encode(), "server: tree mismatch")
        manifest = json.loads(committed(a.repo,a.commit,"server/webapp/ASSETS.json"))
        app = manifest["files"]["app.js"]
        require(isinstance(app,str) and re.fullmatch(r"app-[0-9a-f]{8}\.js",app),"invalid committed app filename")
        allow = committed(a.repo,a.commit,"tools/qfr-cohort/web-runtime-files.txt").decode().splitlines()
        w = {"web/" + (app if n=="@app.js" else n) for n in allow}
        require(len(allow)==len(w)==30 and wf==w|{"BUILD-COHORT.json","MANIFEST.sha256"}, "web: file set mismatch")
        for n in w:
            require(web.read(n)==committed(a.repo,a.commit,"server/webapp/"+n[4:]), f"web: source bytes mismatch: {n}")
        root = "server/product-session/"
        source = git(a.repo,"ls-tree","--name-only","-r",a.commit,"--",root).decode().splitlines()
        allowed = {n for n in source if n.startswith(root) and "/" not in n[len(root):]
                   and n.endswith(".cjs") and not n.endswith(".test.cjs") and not n[len(root):].startswith("test-")}
        allowed.update({root+"standalone.test.cjs",root+"qfremote-product-session.service",
                        root+"STANDALONE.zh-Hans.md","server/ext/qfremote-ext.service"})
        require(sf==allowed|{"README.zh-CN.md","COMMIT.txt","TREE.txt","MANIFEST.sha256"}, "server: file set mismatch")
        for n in allowed:
            require(server.read(n)==committed(a.repo,a.commit,n), f"server: source bytes mismatch: {n}")
        require(server.read("README.zh-CN.md")==server.read(root+"STANDALONE.zh-Hans.md"), "server: README mismatch")
        print(json.dumps({"revision":a.commit,"tree":tree,"web_files":len(w),"server_source_files":len(allowed),
                          "classification":"offline-provenance-only"},sort_keys=True))

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("repo","web","server"):
        p.add_argument("--"+name,type=Path,required=True)
    for name in ("commit","web-sha","server-sha"):
        p.add_argument("--"+name,required=True)
    try:
        verify(p.parse_args())
    except (ValueError, TypeError, KeyError, OSError, BadZipFile, subprocess.CalledProcessError) as exc:
        p.exit(1,f"REJECT: {exc}\n")

if __name__=="__main__":
    main()

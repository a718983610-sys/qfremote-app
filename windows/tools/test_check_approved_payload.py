"""Synthetic fixtures only; never launch applications or project components."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CHECKER = Path(__file__).with_name("check_approved_payload.py")
def h(x): return hashlib.sha256(x).hexdigest()
def encode(x): return json.dumps(x,sort_keys=True,ensure_ascii=False).encode("utf-8")
def put(f,b): f.write_bytes(b); return f
def file_row(path, content): return {"path":path,"bytes":len(content),"sha256":h(content)}


class ApprovedPayloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = tempfile.TemporaryDirectory()
        cls.repo = Path(cls.base.name)/"candidate";cls.repo.mkdir()
        env=dict(os.environ,GIT_AUTHOR_NAME="Fixture",GIT_AUTHOR_EMAIL="fixture@invalid.example",
                 GIT_COMMITTER_NAME="Fixture",GIT_COMMITTER_EMAIL="fixture@invalid.example",
                 GIT_CONFIG_NOSYSTEM="1",GIT_CONFIG_GLOBAL="/dev/null")
        def git(*a,stdin=b""):
            return subprocess.check_output(["git","-C",str(cls.repo),*a],input=stdin,env=env,
                                           stderr=subprocess.DEVNULL).decode().strip()
        git("init","-q","--object-format=sha1");cls.tree=git("mktree")
        cls.commit=git("commit-tree",cls.tree,"-m","fixed inert fixture")
        cls.sibling=git("commit-tree",cls.tree,"-m","different commit, identical tree")
        cls.git=staticmethod(git)

    @classmethod
    def tearDownClass(cls):cls.base.cleanup()

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        base=Path(self.tmp.name);self.stage=base/"stage";self.stage.mkdir();(self.stage/"ui").mkdir()
        self.files={"ui/info.txt":b"alpha","file-manifest.txt":b"fixture internal index"}
        for p,v in self.files.items():put(self.stage/p,v)
        self.rows=[file_row(p,v) for p,v in self.files.items()]
        self.bom={"schema":"qfr.payload-files.v1","commit":self.commit,"tree":self.tree,"files":self.rows}
        self.appr={"schema":"qfr.payload-review.v1","decision":"ACCEPTED_BOM",
                    "review_id":"TEST-NOT-A-PRODUCT","repository":"a718983610-sys/qfremote-app",
                    "commit":self.commit,"tree":self.tree}
        self.b=base/"outside-bom.json";self.a=base/"outside-receipt.json";self.seal()

    def seal(self,raw_bom=None,raw_receipt=None):
        raw=encode(self.bom) if raw_bom is None else raw_bom;put(self.b,raw)
        self.appr["manifest_sha256"]=h(raw)
        raw=encode(self.appr) if raw_receipt is None else raw_receipt;put(self.a,raw);self.pin=h(raw)

    def runcheck(self,pass_ok=False,contains=None,commit=None):
        proc=subprocess.run([sys.executable,str(CHECKER),"--repo",str(self.repo),
                             "--commit",commit or self.commit,"--payload",str(self.stage),
                             "--receipt",str(self.a),"--receipt-sha256",self.pin,
                             "--manifest",str(self.b)],capture_output=True,text=True,timeout=8)
        self.assertEqual(proc.returncode,0 if pass_ok else 1,(proc.stdout,proc.stderr))
        r=json.loads(proc.stdout);self.assertEqual(r["result"],"MATCH_PINNED_BOM" if pass_ok else "REJECT")
        if contains: self.assertIn(contains,r["reason"])
        return r

    def test_01_complete_inert_fixture(self):
        r=self.runcheck(True);self.assertEqual((r["files"],r["bytes"]),(2,sum(map(len,self.files.values()))))
    def test_02_omitted_member(self):
        (self.stage/"ui/info.txt").unlink();self.runcheck(contains="missing member")
    def test_03_self_rebuilt_manifest_after_omitting_member(self):
        (self.stage/"ui/info.txt").unlink();put(self.stage/"file-manifest.txt",b"rebuilt");self.runcheck()
    def test_04_extra_file(self):
        put(self.stage/"extra.txt",b"x");self.runcheck(contains="unexpected member")
    def test_05_same_size_changed(self):
        put(self.stage/"ui/info.txt",b"alpHa");self.runcheck(contains="SHA-256 mismatch")
    def test_06_wrong_external_pin(self):
        self.pin="0"*64;self.runcheck(contains="external receipt pin mismatch")
    def test_07_same_tree_different_commit(self):
        self.runcheck(contains="approval identity mismatch",commit=self.sibling)
    def test_08_wrong_commit_tree_in_approval(self):
        self.appr["tree"]="f"*40;self.seal();self.runcheck(contains="commit/tree mismatch")
    def test_09_wrong_commit_in_bom(self):
        self.bom["commit"]=self.sibling;self.seal();self.runcheck(contains="BOM identity mismatch")
    def test_10_bom_bytes_not_as_approved(self):
        self.b.write_bytes(self.b.read_bytes()+b"\n");self.runcheck(contains="BOM bytes not approved")
    def test_11_duplicate_entry(self):
        self.rows.append(self.rows[0].copy());self.seal();self.runcheck(contains="duplicate manifest path")
    def test_12_case_colliding_directory(self):
        self.rows.append(file_row("UI/other.txt",b""));self.seal();self.runcheck(contains="case alias")
    def test_13_parent_traversal(self):
        self.rows[0]["path"]="../info.txt";self.seal();self.runcheck(contains="unsafe member")
    def test_14_absolute(self):
        self.rows[0]["path"]="/tmp/info.txt";self.seal();self.runcheck(contains="unsafe member")
    def test_15_windows_character_rules(self):
        for n in ["C:/a","x\\a","ui/NUL.txt","a.","a:b","","a//b","a/./b","AUX"]:
            with self.subTest(n=n):
                self.rows[0]["path"]=n;self.seal();self.runcheck()
    def test_16_payload_symlink(self):
        f=self.stage/"ui/info.txt";f.unlink();f.symlink_to(self.a);self.runcheck(contains="linked, special")
    def test_17_payload_directory_symlink(self):
        f=self.stage/"ui";(f/"info.txt").unlink();f.rmdir();f.symlink_to(self.repo,target_is_directory=True);self.runcheck()
    def test_18_hardlinked_member(self):
        os.link(self.stage/"ui/info.txt",self.a.with_suffix(".alias"));self.runcheck(contains="linked, special")
    def test_19_same_payload_trust_files(self):
        self.a=self.stage/"receipt.json";self.seal();self.runcheck(contains="outside payload")
    def test_20_same_repository_trust_files(self):
        self.b=self.repo/"self-bom.json";self.addCleanup(self.b.unlink,missing_ok=True);self.seal();self.runcheck(contains="outside payload")
    def test_21_receipt_is_not_approval(self):
        self.appr["decision"]="DRAFT";self.seal();self.runcheck(contains="wrong profile")
    def test_22_duplicate_json_key(self):
        self.seal(raw_bom=encode(self.bom).replace(b'{"commit":',b'{"commit":"dupe","commit":',1))
        self.runcheck(contains="duplicate JSON key")
    def test_23_zero_entries_or_wrong_size_type(self):
        self.rows[0]["bytes"]=True;self.seal();self.runcheck(contains="invalid BOM size")
        self.rows.clear();self.seal();self.runcheck(contains="invalid BOM file count")
    def test_24_source_identity_cannot_be_branch(self):
        self.runcheck(contains="invalid external pin",commit="main")
    def test_25_missing_git_object(self):
        self.appr["commit"]="a"*40;self.seal();self.runcheck(contains="Git identity",commit="a"*40)
    def test_26_extra_empty_directory(self):
        (self.stage/"empty-dir").mkdir();self.runcheck(contains="unexpected directory")
    def test_27_manifest_file_directory_collision(self):
        self.rows.append(file_row("ui",b""));self.seal();self.runcheck(contains="file-directory collision")
    def test_28_linked_bom_cannot_be_approval(self):
        os.link(self.b,self.b.with_suffix(".copy"));self.runcheck(contains="metadata not a single regular file")
    def test_29_test_uses_local_git_only(self):
        envfile=os.environ.get("GIT_DIR");os.environ["GIT_DIR"]="/nonexistent"
        try: self.runcheck(True)
        finally:
            if envfile is None:os.environ.pop("GIT_DIR")
            else:os.environ["GIT_DIR"]=envfile
    def test_30_wrong_bom_tree(self):
        self.bom["tree"]="e"*40;self.seal();self.runcheck(contains="BOM identity mismatch")
    def test_31_wrong_repository(self):
        self.appr["repository"]="not-the-approved-project";self.seal();self.runcheck(contains="wrong profile")


if __name__=="__main__": unittest.main(verbosity=2)

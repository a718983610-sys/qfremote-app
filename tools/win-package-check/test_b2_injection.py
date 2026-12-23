#!/usr/bin/env python3
"""Negative & positive tests for Windows B2 companion injection anti-self-certification."""
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_b2_injection as vbi

REPO_ROOT = Path(__file__).resolve().parents[2]
passed = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global passed
    if not cond:
        raise AssertionError(f"[FAIL] {name}: {detail}")
    passed += 1
    print(f"[PASS] {name}" + (f" ({detail})" if detail else ""))


def expect_reject(name: str, fn, substr: str) -> None:
    try:
        fn()
    except ValueError as exc:
        msg = str(exc)
        check(name, substr.lower() in msg.lower(), msg)
        return
    raise AssertionError(f"[FAIL] {name}: expected ValueError containing {substr!r}, but succeeded")


def build_valid_fixture(tmp: Path) -> tuple[Path, Path, dict[str, str]]:
    art_dir = tmp / "artifact"
    art_dir.mkdir(parents=True, exist_ok=True)
    hashes: dict[str, str] = {}
    companions = {}
    for basename, dst in vbi.EXPECTED_ITEMS:
        content = f"clean-b2-payload-{basename}".encode("utf-8")
        (art_dir / basename).write_bytes(content)
        sha = hashlib.sha256(content).hexdigest()
        hashes[basename] = sha
        companions[basename] = {"dst": dst, "sha256": sha}
    pinned = tmp / "pinned.json"
    pinned.write_text(
        json.dumps({"schemaVersion": 1, "status": "APPROVED_PARENT_B2", "companions": companions}),
        encoding="utf-8",
    )
    return pinned, art_dir, hashes


def main() -> int:
    # 1. Repo's real placeholder manifest MUST reject injection
    repo_manifest = REPO_ROOT / "tools/win-package-check/b2-companions-sha256.json"
    expect_reject(
        "neg-1: repo placeholder b2-companions-sha256.json rejects injection",
        lambda: vbi.load_pinned_manifest(repo_manifest),
        "PENDING_PARENT_B2",
    )

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        # 2. Missing pinned manifest MUST reject
        expect_reject(
            "neg-2: missing pinned manifest rejects",
            lambda: vbi.load_pinned_manifest(tmp / "nonexistent.json"),
            "missing",
        )

        # 3. Placeholder SHA-256 even if status tampered -> MUST reject
        bad_sha_manifest = tmp / "bad-sha.json"
        bad_companions = {n: {"dst": d, "sha256": "TBD_PARENT_B2_SHA256"} for n, d in vbi.EXPECTED_ITEMS}
        bad_sha_manifest.write_text(
            json.dumps({"status": "APPROVED_PARENT_B2", "companions": bad_companions}),
            encoding="utf-8",
        )
        expect_reject(
            "neg-3: placeholder SHA-256 in pinned manifest rejects",
            lambda: vbi.load_pinned_manifest(bad_sha_manifest),
            "placeholder or invalid SHA-256",
        )

        pinned, art_dir, hashes = build_valid_fixture(tmp)
        loaded = vbi.load_pinned_manifest(pinned)
        check("pos-1: approved 12-item pinned manifest loads", len(loaded) == 12)

        # 4. Dispatch manifest cannot bypass placeholder pinned manifest (CLI test)
        good_meta = json.dumps({
            "path": ".github/workflows/b2-windows-companions.yml",
            "head_branch": "main",
            "status": "completed",
            "conclusion": "success",
            "repository": {"full_name": "a718983610-sys/qfremote-app"},
        })
        proc = subprocess.run(
            [
                sys.executable,
                str(REPO_ROOT / "tools/win-package-check/verify_b2_injection.py"),
                "--pinned-manifest", str(repo_manifest),
                "--dispatch-manifest", json.dumps(hashes),
                "--run-meta-json", good_meta,
                "--expected-repo", "a718983610-sys/qfremote-app",
                "--artifact-dir", str(art_dir),
                "--repo-root", str(tmp / "stage"),
                "--dry-run",
            ],
            capture_output=True,
            text=True,
        )
        check(
            "neg-4: dispatch manifest cannot bypass placeholder pinned manifest",
            proc.returncode != 0 and "PENDING_PARENT_B2" in proc.stderr,
            proc.stderr.strip(),
        )

        # 5. Dispatch manifest mismatching approved pinned manifest -> REJECT
        tampered_dispatch = dict(hashes)
        tampered_dispatch["QFRLEA.exe"] = "0" * 64
        expect_reject(
            "neg-5: dispatch manifest mismatch rejects",
            lambda: vbi.verify_dispatch_manifest_crosscheck(loaded, json.dumps(tampered_dispatch)),
            "mismatch",
        )

        # 6. Self-creatable branches b2/windows-companions & release/b2-companions -> REJECT
        for bad_br in ("b2/windows-companions", "release/b2-companions", "bot/fake"):
            bad_meta = {
                "path": ".github/workflows/b2-windows-companions.yml",
                "head_branch": bad_br,
                "status": "completed",
                "conclusion": "success",
                "repository": {"full_name": "a718983610-sys/qfremote-app"},
            }
            expect_reject(
                f"neg-6: self-creatable branch {bad_br!r} rejected",
                lambda m=bad_meta: vbi.verify_run_provenance(
                    m,
                    "a718983610-sys/qfremote-app",
                    vbi.DEFAULT_ALLOWED_WORKFLOWS,
                    vbi.DEFAULT_ALLOWED_BRANCHES,
                    workflow_exists_fn=lambda r, w, b: True,
                ),
                "not in protected allowlist",
            )

        # 7. Workflow file does NOT exist on protected branch main -> REJECT
        meta_main = {
            "path": ".github/workflows/b2-windows-companions.yml",
            "head_branch": "main",
            "status": "completed",
            "conclusion": "success",
            "repository": {"full_name": "a718983610-sys/qfremote-app"},
        }
        expect_reject(
            "neg-7: workflow path missing on protected branch main rejected",
            lambda: vbi.verify_run_provenance(
                meta_main,
                "a718983610-sys/qfremote-app",
                vbi.DEFAULT_ALLOWED_WORKFLOWS,
                vbi.DEFAULT_ALLOWED_BRANCHES,
                workflow_exists_fn=lambda r, w, b: False,
            ),
            "does not exist on protected branch",
        )

        # 8. Artifact containing unexpected extra file -> REJECT
        extra_file = art_dir / "unexpected-dropper.exe"
        extra_file.write_bytes(b"extra")
        expect_reject(
            "neg-8: artifact with unexpected extra file rejected",
            lambda: vbi.verify_and_stage_artifact(art_dir, tmp / "stage", loaded, dry_run=True),
            "unexpected extra file",
        )
        extra_file.unlink()

        # 9. Positive: clean 12-item artifact passes dry-run
        staged = vbi.verify_and_stage_artifact(art_dir, tmp / "stage", loaded, dry_run=True)
        check("pos-2: exact 12-item clean artifact passes", len(staged) == 12)

        empty = art_dir / "empty-extra"
        empty.mkdir()
        expect_reject(
            "neg-11: empty directory in artifact counts as extra",
            lambda: vbi.verify_and_stage_artifact(art_dir, tmp / "stage", loaded, dry_run=True),
            "unexpected extra file",
        )
        empty.rmdir()

        broken = art_dir / "broken-link"
        broken.symlink_to(art_dir / "does-not-exist")
        expect_reject(
            "neg-12: broken symlink in artifact counts as extra",
            lambda: vbi.verify_and_stage_artifact(art_dir, tmp / "stage", loaded, dry_run=True),
            "unexpected extra file",
        )
        broken.unlink()

        meta_shell = {
            "path": ".github/workflows/b2-windows-companions.yml",
            "head_branch": "main",
            "head_sha": "a" * 40,
            "status": "completed",
            "conclusion": "success",
            "repository": {"full_name": "a718983610-sys/qfremote-app"},
        }
        expect_reject(
            "neg-13: missing head_sha cannot borrow an old run",
            lambda: vbi.verify_run_provenance(
                {k: v for k, v in meta_shell.items() if k != "head_sha"},
                "a718983610-sys/qfremote-app",
                vbi.DEFAULT_ALLOWED_WORKFLOWS,
                vbi.DEFAULT_ALLOWED_BRANCHES,
                workflow_exists_fn=lambda r, w, b: True,
                workflow_blob_fn=lambda r, w, ref: "b" * 40,
            ),
            "借壳",
        )
        expect_reject(
            "neg-14: workflow blob mismatch rejects a borrowed shell",
            lambda: vbi.verify_run_provenance(
                meta_shell,
                "a718983610-sys/qfremote-app",
                vbi.DEFAULT_ALLOWED_WORKFLOWS,
                vbi.DEFAULT_ALLOWED_BRANCHES,
                workflow_exists_fn=lambda r, w, b: True,
                workflow_blob_fn=lambda r, w, ref: ("c" * 40) if ref == "main" else ("d" * 40),
            ),
            "借壳",
        )
        proved = vbi.verify_run_provenance(
            meta_shell,
            "a718983610-sys/qfremote-app",
            vbi.DEFAULT_ALLOWED_WORKFLOWS,
            vbi.DEFAULT_ALLOWED_BRANCHES,
            workflow_exists_fn=lambda r, w, b: True,
            workflow_blob_fn=lambda r, w, ref: "e" * 40,
        )
        check("pos-3: matching workflow blob at head_sha and branch accepted", proved.get("workflow_blob") == "e" * 40)

        # 10. Postbuild scan missing install-manifest.template.json -> REJECT
        post_dir = tmp / "postbuild"
        post_dir.mkdir()
        for basename, _ in vbi.EXPECTED_ITEMS:
            if basename == "install-manifest.template.json":
                continue
            (post_dir / basename).write_bytes(b"clean")
        out_json = tmp / "postbuild-out.json"
        p_miss = subprocess.run(
            [
                sys.executable,
                str(REPO_ROOT / "tools/win-package-check/scan_pe_retired_markers.py"),
                "--stage", "postbuild-neg-test",
                "--expected-companions", ",".join(n for n, _ in vbi.EXPECTED_ITEMS),
                "--out", str(out_json),
                str(post_dir),
            ],
            capture_output=True,
            text=True,
        )
        check(
            "neg-9: postbuild scan missing install-manifest.template.json fails",
            p_miss.returncode != 0 and "install-manifest.template.json" in out_json.read_text(encoding="utf-8"),
            f"exit={p_miss.returncode}",
        )

        # 11. UTF-16LE encoded .ps1 containing meshcentral -> REJECT
        utf16_dir = tmp / "utf16-test"
        utf16_dir.mkdir()
        (utf16_dir / "install.ps1").write_bytes("Write-Host 'MeshCentral'\n".encode("utf-16le"))
        out_u16 = tmp / "u16-out.json"
        p_u16 = subprocess.run(
            [
                sys.executable,
                str(REPO_ROOT / "tools/win-package-check/scan_pe_retired_markers.py"),
                "--stage", "utf16-neg-test",
                "--out", str(out_u16),
                str(utf16_dir),
            ],
            capture_output=True,
            text=True,
        )
        check(
            "neg-10: UTF-16LE .ps1 hiding meshcentral rejected",
            p_u16.returncode != 0 and "meshcentral" in out_u16.read_text(encoding="utf-8"),
            f"exit={p_u16.returncode}",
        )

    print(f"test_b2_injection PASS {passed}/{passed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

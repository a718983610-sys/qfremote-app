#!/usr/bin/env python3
"""Fail-closed provenance & SHA-256 verification for external Windows B2 companion injection.

Security invariants (Batch 5 anti-self-certification):
1. Repository-pinned manifest (tools/win-package-check/b2-companions-sha256.json) is the SOLE
   source of truth. If missing, status != APPROVED_PARENT_B2, or any of the 12 items is missing
   or has a placeholder/non-64-hex SHA-256, injection MUST fail closed.
2. workflow_dispatch SHA-256 manifest input is CROSS-CHECK ONLY: it can never override or bypass
   the repository-pinned manifest; if provided, it must match the pinned manifest 1:1.
3. Source branch allowlist only allows protected parent branch(es) (default: main); self-creatable
   feature/release branches (b2/windows-companions, release/b2-companions) are rejected.
4. Source workflow path must actually exist on the protected branch (checked via GitHub Contents API).
5. Downloaded artifact directory must contain EXACTLY the 12 expected files (0 missing, 0 duplicates,
   0 unexpected extra files). Empty directories and symlinks, including broken symlinks, count as extras.
6. The source run's head_sha must resolve to the same workflow git blob as the protected branch tip.
   An older run cannot be reused as a shell around a workflow that has since changed.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

EXPECTED_ITEMS = [
    ("QFRLEA.exe", "windows/lea/QFRLEA.exe"),
    ("qf-lea-client.exe", "windows/lea/qf-lea-client.exe"),
    ("QFLockService.exe", "windows/privacy-lock/app/QFLockService.exe"),
    ("qf-lockctl.exe", "windows/privacy-lock/app/qf-lockctl.exe"),
    ("QFLockUI.exe", "windows/privacy-lock/app/QFLockUI.exe"),
    ("qf-lockupdater.exe", "windows/privacy-lock/app/qf-lockupdater.exe"),
    ("install-lea.ps1", "windows/install-lea.ps1"),
    ("install-system-services.ps1", "windows/install-system-services.ps1"),
    ("install.ps1", "windows/privacy-lock/install.ps1"),
    ("install-upgrade.ps1", "windows/privacy-lock/install-upgrade.ps1"),
    ("uninstall.ps1", "windows/privacy-lock/uninstall.ps1"),
    ("install-manifest.template.json", "windows/privacy-lock/install-manifest.template.json"),
]
EXPECTED_BASENAMES = {name for name, _ in EXPECTED_ITEMS}
EXPECTED_DST_MAP = dict(EXPECTED_ITEMS)
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")

DEFAULT_ALLOWED_WORKFLOWS = {
    ".github/workflows/b2-windows-companions.yml",
    ".github/workflows/windows-b2-companions.yml",
}
# Only protected parent branch(es) allowed; self-creatable branches removed.
DEFAULT_ALLOWED_BRANCHES = {"main"}


def load_pinned_manifest(pinned_path: Path) -> dict[str, str]:
    if not pinned_path.is_file():
        raise ValueError(f"REJECTED: repository-pinned manifest missing: {pinned_path}")
    try:
        raw = json.loads(pinned_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"REJECTED: failed to parse pinned manifest {pinned_path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError("REJECTED: pinned manifest must be a JSON object")
    status = raw.get("status")
    if status != "APPROVED_PARENT_B2":
        raise ValueError(
            f"REJECTED: pinned manifest status={status!r} (must be 'APPROVED_PARENT_B2'; "
            "placeholder/pending manifest blocks all injection)"
        )
    companions = raw.get("companions")
    if not isinstance(companions, dict):
        raise ValueError("REJECTED: pinned manifest missing 'companions' object")

    unknown = sorted(set(companions.keys()) - EXPECTED_BASENAMES)
    if unknown:
        raise ValueError(f"REJECTED: pinned manifest contains unexpected entries: {unknown}")

    pinned: dict[str, str] = {}
    for basename, expected_dst in EXPECTED_ITEMS:
        entry = companions.get(basename)
        if isinstance(entry, dict):
            sha = str(entry.get("sha256", "")).strip().lower()
            dst = str(entry.get("dst", "")).strip()
            if dst and dst != expected_dst:
                raise ValueError(f"REJECTED: pinned manifest dst mismatch for {basename}: {dst!r} != {expected_dst!r}")
        elif isinstance(entry, str):
            sha = entry.strip().lower()
        else:
            raise ValueError(f"REJECTED: pinned manifest missing required companion: {basename}")
        if not HEX64_RE.match(sha):
            raise ValueError(
                f"REJECTED: pinned manifest has placeholder or invalid SHA-256 for {basename}: {sha!r}"
            )
        pinned[basename] = sha
    return pinned


def verify_dispatch_manifest_crosscheck(pinned_hashes: dict[str, str], dispatch_manifest_raw: str) -> None:
    """Dispatch manifest is cross-check ONLY, never authoritative."""
    raw = (dispatch_manifest_raw or "").strip()
    if not raw:
        return
    try:
        parsed = json.loads(raw)
    except Exception as exc:
        raise ValueError(f"REJECTED: dispatch manifest is not valid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("REJECTED: dispatch manifest must be a JSON object")
    if set(parsed.keys()) != EXPECTED_BASENAMES:
        missing = sorted(EXPECTED_BASENAMES - set(parsed.keys()))
        extra = sorted(set(parsed.keys()) - EXPECTED_BASENAMES)
        raise ValueError(
            f"REJECTED: dispatch manifest keys do not match pinned 12 items (missing={missing}, extra={extra})"
        )
    for basename in sorted(EXPECTED_BASENAMES):
        d_sha = str(parsed.get(basename, "")).strip().lower()
        p_sha = pinned_hashes[basename]
        if d_sha != p_sha:
            raise ValueError(
                f"REJECTED: dispatch manifest SHA-256 mismatch against pinned manifest for {basename}: "
                f"dispatch={d_sha!r} != pinned={p_sha!r}"
            )


def check_workflow_exists_via_gh(repo: str, wf_path: str, branch: str) -> bool:
    """Verify workflow file exists on the protected branch via GitHub Contents API."""
    api_path = f"repos/{repo}/contents/{wf_path}?ref={branch}"
    proc = subprocess.run(
        ["gh", "api", api_path],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return False
    try:
        data = json.loads(proc.stdout)
    except Exception:
        return False
    return isinstance(data, dict) and data.get("type") == "file" and data.get("path") == wf_path


def fetch_workflow_blob_sha(repo: str, wf_path: str, ref: str) -> str | None:
    """Git blob sha of the workflow file at ref, via the GitHub Contents API. None if missing."""
    api_path = f"repos/{repo}/contents/{wf_path}?ref={ref}"
    proc = subprocess.run(
        ["gh", "api", api_path, "--jq", ".sha"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return None
    sha = (proc.stdout or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        return None
    return sha


def verify_run_provenance(
    run_meta: dict,
    expected_repo: str,
    allowed_workflows: set[str],
    allowed_branches: set[str],
    workflow_exists_fn=check_workflow_exists_via_gh,
    workflow_blob_fn=fetch_workflow_blob_sha,
) -> dict:
    wf_path = str(run_meta.get("path") or "").strip()
    head_branch = str(run_meta.get("head_branch") or "").strip()
    status = str(run_meta.get("status") or "").strip()
    conclusion = str(run_meta.get("conclusion") or "").strip()
    repo = str((run_meta.get("repository") or {}).get("full_name") or "").strip()

    if repo != expected_repo:
        raise ValueError(f"REJECTED: source repo {repo!r} != {expected_repo!r}")
    if wf_path not in allowed_workflows:
        raise ValueError(f"REJECTED: source workflow {wf_path!r} not in allowlist {sorted(allowed_workflows)}")
    if head_branch not in allowed_branches:
        raise ValueError(
            f"REJECTED: source branch {head_branch!r} not in protected allowlist {sorted(allowed_branches)}"
        )
    if status != "completed" or conclusion != "success":
        raise ValueError(
            f"REJECTED: source run status={status!r}, conclusion={conclusion!r} (must be completed/success)"
        )
    if not workflow_exists_fn(expected_repo, wf_path, head_branch):
        raise ValueError(
            f"REJECTED: workflow file {wf_path!r} does not exist on protected branch {head_branch!r}"
        )
    head_sha = str(run_meta.get("head_sha") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{40}", head_sha):
        raise ValueError(
            "REJECTED: 借壳 source run is missing head_sha; an old run cannot be reused as a shell"
        )
    blob_at_sha = workflow_blob_fn(expected_repo, wf_path, head_sha)
    blob_at_branch = workflow_blob_fn(expected_repo, wf_path, head_branch)
    if not blob_at_sha or not blob_at_branch or blob_at_sha != blob_at_branch:
        raise ValueError(
            "REJECTED: 借壳 workflow blob at head_sha "
            f"{head_sha} does not match protected branch {head_branch} "
            f"(blob_at_sha={blob_at_sha!r}, blob_at_branch={blob_at_branch!r})"
        )
    return {
        "repo": repo,
        "workflow": wf_path,
        "branch": head_branch,
        "head_sha": head_sha,
        "workflow_blob": blob_at_sha,
        "status": status,
        "conclusion": conclusion,
    }


def _artifact_entries(src_root: Path) -> tuple[list[Path], list[str]]:
    """Regular files, plus extras: empty directories and any symlink (including broken ones)."""
    files: list[Path] = []
    extras: list[str] = []
    for dirpath, dirnames, filenames in os.walk(src_root, followlinks=False):
        kept: list[str] = []
        for name in list(dirnames):
            path = Path(dirpath) / name
            if path.is_symlink():
                extras.append(str(path.relative_to(src_root)) + " (symlink-dir)")
            else:
                kept.append(name)
        dirnames[:] = kept
        here = Path(dirpath)
        if here != src_root and not filenames and not dirnames:
            extras.append(str(here.relative_to(src_root)) + " (empty-dir)")
        for name in filenames:
            path = Path(dirpath) / name
            if path.is_symlink() or not path.is_file():
                kind = "broken-symlink" if path.is_symlink() and not path.exists() else "symlink"
                extras.append(str(path.relative_to(src_root)) + f" ({kind})")
            else:
                files.append(path)
    return files, extras


def verify_and_stage_artifact(
    src_root: Path,
    repo_root: Path,
    pinned_hashes: dict[str, str],
    dry_run: bool = False,
) -> dict[str, str]:
    if not src_root.is_dir():
        raise ValueError(f"REJECTED: artifact directory does not exist: {src_root}")
    all_files, extra_entries = _artifact_entries(src_root)
    if not all_files and not extra_entries:
        raise ValueError("REJECTED: downloaded artifact directory is empty")

    extra_files = [str(p.relative_to(src_root)) for p in all_files if p.name not in EXPECTED_BASENAMES]
    extra_files.extend(extra_entries)
    if extra_files:
        raise ValueError(f"REJECTED: unexpected extra file(s) in artifact: {extra_files}")

    by_name: dict[str, list[Path]] = {name: [] for name in EXPECTED_BASENAMES}
    for p in all_files:
        by_name[p.name].append(p)

    verified_sources: list[tuple[Path, Path, str]] = []
    for basename, dst_rel in EXPECTED_ITEMS:
        matches = by_name[basename]
        if len(matches) == 0:
            raise ValueError(f"REJECTED: missing companion/script in artifact: {basename}")
        if len(matches) > 1:
            raise ValueError(
                f"REJECTED: duplicate files named {basename} in artifact: {[str(m) for m in matches]}"
            )
        src = matches[0]
        actual_sha = hashlib.sha256(src.read_bytes()).hexdigest()
        exp_sha = pinned_hashes[basename]
        if actual_sha != exp_sha:
            raise ValueError(
                f"REJECTED: SHA-256 mismatch for {basename}: expected={exp_sha}, actual={actual_sha}"
            )
        verified_sources.append((src, repo_root / dst_rel, actual_sha))

    staged: dict[str, str] = {}
    for src, dst, sha in verified_sources:
        if not dry_run:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        rel = str(dst.relative_to(repo_root))
        staged[rel] = sha
    return staged


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pinned-manifest", default="tools/win-package-check/b2-companions-sha256.json")
    parser.add_argument("--dispatch-manifest", default="")
    parser.add_argument("--run-meta-json", required=True, help="JSON string or @path to run metadata JSON")
    parser.add_argument("--expected-repo", required=True)
    parser.add_argument("--allowed-workflows", default=",".join(sorted(DEFAULT_ALLOWED_WORKFLOWS)))
    parser.add_argument("--allowed-branches", default=",".join(sorted(DEFAULT_ALLOWED_BRANCHES)))
    parser.add_argument("--artifact-dir", required=True)
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    try:
        # 1. Pinned manifest MUST be valid & non-placeholder FIRST (cannot be bypassed by dispatch input)
        pinned_hashes = load_pinned_manifest(Path(args.pinned_manifest))
        # 2. Optional dispatch manifest cross-check only
        verify_dispatch_manifest_crosscheck(pinned_hashes, args.dispatch_manifest)
        # 3. Provenance check including workflow file existence on protected branch
        run_meta_raw = (
            Path(args.run_meta_json[1:]).read_text(encoding="utf-8")
            if args.run_meta_json.startswith("@")
            else args.run_meta_json
        )
        run_meta = json.loads(run_meta_raw)
        allowed_wf = {x.strip() for x in args.allowed_workflows.split(",") if x.strip()}
        allowed_br = {x.strip() for x in args.allowed_branches.split(",") if x.strip()}
        prov = verify_run_provenance(
            run_meta,
            args.expected_repo,
            allowed_wf,
            allowed_br,
            workflow_blob_fn=fetch_workflow_blob_sha,
        )
        print(f"[b2-provenance] OK {json.dumps(prov)}")
        # 4. Artifact verification (exact 12 items, 0 extra files, exact SHA-256)
        staged = verify_and_stage_artifact(
            Path(args.artifact_dir), Path(args.repo_root), pinned_hashes, dry_run=args.dry_run
        )
        for rel, sha in staged.items():
            print(f"[b2-verified] {rel} sha256={sha}")
        return 0
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""B2 核定清单核对：CI 从源码重编伴随件后，实算 12 件 SHA-256 并与
仓库钉版清单 tools/win-package-check/b2-companions-sha256.json 比对。

- 清单仍为占位符（首轮核定）：只产出实测哈希 JSON 供批准材料使用，
  退出 0 并明示 PENDING（不自批、不改 status）。
- 清单已填真实哈希（待批/已批）：任一件不一致即退出 1（可复现构建漂移
  或清单过期都必须红，不许靠改清单蒙混——改清单须重新走批准）。
- status 批准（PENDING_PARENT_B2 -> APPROVED_PARENT_B2）只能由批准人改，
  本脚本永不改清单文件。
"""
import argparse
import hashlib
import json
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


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--pinned", default="tools/win-package-check/b2-companions-sha256.json")
    ap.add_argument("--emit", default="")
    args = ap.parse_args()
    root = Path(args.root)
    pinned_path = root / args.pinned
    pinned = json.loads(pinned_path.read_text(encoding="utf-8"))
    status = pinned.get("status", "")
    companions = pinned.get("companions", {})

    measured = {}
    for name, dst in EXPECTED_ITEMS:
        path = root / dst
        if not path.is_file():
            print(f"B2_MISSING {name} {dst}", file=sys.stderr)
            return 1
        measured[name] = {"dst": dst, "bytes": path.stat().st_size, "sha256": sha256(path)}

    placeholders = [
        name for name, _ in EXPECTED_ITEMS
        if not isinstance(companions.get(name), dict)
        or len(str(companions[name].get("sha256", ""))) != 64
        or any(c not in "0123456789abcdef" for c in str(companions[name].get("sha256", "")).lower())
    ]
    mismatches = []
    if not placeholders:
        for name, _ in EXPECTED_ITEMS:
            want = str(companions[name]["sha256"]).lower()
            if companions[name].get("dst") != measured[name]["dst"]:
                mismatches.append(f"{name} dst {companions[name].get('dst')} != {measured[name]['dst']}")
            if want != measured[name]["sha256"]:
                mismatches.append(f"{name} pinned={want} measured={measured[name]['sha256']}")

    result = {
        "status": status,
        "approval": "PENDING" if status != "APPROVED_PARENT_B2" else "APPROVED",
        "placeholders": placeholders,
        "mismatches": mismatches,
        "companions": measured,
    }
    text = json.dumps(result, indent=2, ensure_ascii=False)
    print(text)
    if args.emit:
        Path(args.emit).write_text(text + "\n", encoding="utf-8")
    if mismatches:
        print("B2_PINNED_MISMATCH: " + "; ".join(mismatches), file=sys.stderr)
        return 1
    if placeholders:
        print(f"B2_PENDING_PLACEHOLDER: {len(placeholders)} items not yet pinned; "
              "measured hashes emitted for approval material", file=sys.stderr)
    else:
        print(f"B2_PINNED_OK: 12/12 match (approval={result['approval']})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

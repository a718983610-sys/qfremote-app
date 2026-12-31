"""Static byte-level verification of two disclosures on the recovered main.
This script reads Git objects only; it does not load or execute application code.
"""
import subprocess

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
CHECKER = "ops/integrate-20261230/check-disclosure-new-main.py"
WORKFLOW = ".github/workflows/disclosure-new-main-20261231.yml"
DISCLOSURES = (
    (
        "android-app/lib/ui/about.dart",
        "8bc2cbeb9fca716027e038de638f05622e75a647",
        "                        ? '下载完成，完整性核对通过'",
        "                        ? '下载完成，完整性核对通过。完整性通过不代表签名已验证，也不代表正式发布。仅安装官方发布且签名已核验的安装包；无法核验时，请勿安装。'",
    ),
    (
        "server/ext/account-selfservice-page.js",
        "4b4f0cdf833e80a35f0a6b084bd9c15955a80441",
        "      ? '<p class=\"note\">确认后进入 15 天冷静期。期间重新登录并通过核验，会自动取消注销。到期未重新登录才开始处理；处理完成后不可恢复。设备、机器指纹绑定、注册台账、密钥、会话、账号关联和个人资料按清单处理，必要订单与审计依法留存。</p></div>'",
        "      ? '<p class=\"note\">确认后进入 15 天冷静期。期间同一账号本人主动成功登录并通过核验，会自动取消注销申请；登录失败、后台刷新或静默续期均不会取消。到期不代表已注销；删除执行须经批准并开启后才可处理，以实际状态确认为准。处理完成后不可恢复。设备、机器指纹绑定、注册台账、密钥、会话、账号关联和个人资料按清单处理，必要订单与审计依法留存。</p></div>'",
    ),
)
RECOVERED = {
    "server/ext/lea/lea-channel.js": "fd41c15d90f4acbc3efd951c5211a5bb1608d480",
    "server/ext/lea/lea-core.js": "16d2cd0c09ab6b40d118e588efaec1b37ead9117",
    "server/ext/lea/lea-routes.js": "40223066f25bb9807f5ea9c80a7ab2a70c9d5514",
    "server/ext/orders-core.js": "bdaca0c6226026967ea962784567883b122250a4",
    "server/ext/page.js": "b54b0f275a39194164ea0fcd4121d9fd6c1578fd",
    "server/ext/pay-ledger.js": "954aa3c9e7afef77cae00f549bcf763dd1931f54",
    "server/ext/pay-verify-queue.js": "1bb2045b5338c9f5ac4c8671ea9cc073e2e76fd6",
    "server/ext/pay-verify-routes.js": "e3f72a0cc214f8ff46a29b8da0ec1b4842db8de1",
    "server/ext/permission-settings.js": "c16f326f8fb45c4fa87762b8b36d3fe51dd404f2",
    "server/ext/product-session-path.js": "707949966551977e2d83b1a512b0e95a99382ff4",
    "server/ext/server.js": "3955075d72534de3bf881e4902aa022bcd69b631",
}
LICENSE_PATH = "server/ext/license-core.js"
LICENSE_BLOB = "fa0cb8d6d1d9529531f52f2e0ed2ff1399b1cc37"

def git(*args):
    return subprocess.check_output(["git", *args])

def require(condition, message):
    if not condition:
        raise SystemExit("FAIL " + message)

def show(ref, path):
    return git("show", f"{ref}:{path}")

def blob(ref, path):
    return git("rev-parse", f"{ref}:{path}").decode("ascii").strip()

head = git("rev-parse", "HEAD").decode("ascii").strip()
print("HEAD=" + head)
print("BASE=" + BASE)
require(git("merge-base", BASE, head).decode("ascii").strip() == BASE,
        "candidate not descended from fixed recovered main")

base_with_new = 0
candidate_pass = 0
for path, base_sha, old, new in DISCLOSURES:
    before = show(BASE, path)
    after = show(head, path)
    old, new = old.encode("utf-8"), new.encode("utf-8")
    require(blob(BASE, path) == base_sha, "base blob changed: " + path)
    require(before.count(old) == 1, "base text must occur exactly once: " + path)
    base_with_new += int(new in before)
    require(before.count(new) == 0, "base unexpectedly includes new text: " + path)
    require(after == before.replace(old, new, 1), "non-authorized bytes changed: " + path)
    require(git("ls-tree", BASE, "--", path).split(b" ", 1)[0] ==
            git("ls-tree", head, "--", path).split(b" ", 1)[0],
            "file mode differs: " + path)
    candidate_pass += 1
    print("EXACT_TEXT_ONLY PASS " + path)
print(f"BASE_NEW_DISCLOSURES {base_with_new}/2")
print(f"CURRENT_EXACT_DISCLOSURES {candidate_pass}/2")
print("NON_DISCLOSURE_BYTES_UNCHANGED PASS")

for path, expected_sha in RECOVERED.items():
    require(blob(BASE, path) == expected_sha, "base recovery pin differs: " + path)
    require(blob(head, path) == expected_sha, "candidate recovery blob differs: " + path)
    require(git("ls-tree", BASE, "--", path) == git("ls-tree", head, "--", path),
            "candidate recovery tree entry differs: " + path)
    print("RECOVERY_BLOB_UNCHANGED PASS " + path)
print(f"RECOVERED_MAIN_FILES_UNCHANGED {len(RECOVERED)}/11")
require(blob(BASE, LICENSE_PATH) == LICENSE_BLOB and blob(head, LICENSE_PATH) == LICENSE_BLOB,
        "license frozen blob differs")
require(git("ls-tree", BASE, "--", LICENSE_PATH) == git("ls-tree", head, "--", LICENSE_PATH),
        "license tree entry differs")
print("FROZEN_LICENSE_UNCHANGED PASS")

allowed = {path for path, _, _, _ in DISCLOSURES} | {CHECKER, WORKFLOW}
changed = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head).decode("utf-8").split("\x00")) - {""}
require(changed == allowed, "unexpected or missing paths")
print("CHANGED_PATHS_EXACT 4/4")
print("STATIC_ONLY no application code executed, no product artifact built")

/* QFRLEA 核心逻辑单测（Linux 沙箱可跑；Windows 服务本体不在此列）。
 *
 * 编译＋运行（见 run_tests.sh）：
 *   gcc -O1 -Wall -Wextra -DLEA_TEST_UNSIGNED=1 -o test_lea test_lea.c \
 *       ../lea_protocol.c ../lea_crypto.c ../lea_state.c ../lea_audit.c
 *   ./test_lea
 * 严格模式（验 fail-closed）：
 *   gcc -O1 -Wall -Wextra -o test_lea_strict test_lea.c \
 *       ../lea_protocol.c ../lea_crypto.c ../lea_state.c ../lea_audit.c
 *   ./test_lea_strict
 *
 * 覆盖：协议解析、签名验签占位、幂等去重、准入拒绝各码、脚本白名单
 * 判定（路径部分＋文件 hash）、app.open 白名单 hash 钉死（H16）、队列超限、
 * 审计脱敏、SHA-256 向量。
 * Windows 服务本体（QFRLEA.c、qf-lea-client.c）无法在 Linux 沙箱运行，
 * 只做 mingw 交叉编译检查，须 Windows 真机／Wine 验证（见 README）。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include "../lea_protocol.h"
#include "../lea_crypto.h"
#include "../lea_state.h"
#include "../lea_audit.h"
#include "../lea_filewrite.h" /* batch1-fix3：file.write 原子写 */
#include "../lea_install.h" /* A1：首装服务子命令纯函数（版本比较／清单解析） */
#include "../lea_local.h" /* S-021：本机控制状态（暂停／授权／撤销／状态查询） */
#include "../lea_appclose.h" /* batch1-fix2：app.close 全量核对（纯逻辑可单测） */
#include "../lea_diag.h" /* A16-S2：结构化调用方拒绝诊断（纯逻辑可单测） */
#include "../whitelist.h" /* H16：app.open 白名单 hash（W_USH_EXE_SHA256）须与发版 USH 一致 */

static int g_pass = 0, g_fail = 0;
#define CHECK(cond, name) do { \
    if (cond) { g_pass++; printf("PASS %s\n", name); } \
    else { g_fail++; printf("FAIL %s\n", name); } \
} while (0)
#define CHECK_STR_EQ(a, b, name) CHECK(strcmp((a), (b)) == 0, name)

/* 抓 stdout 到临时文件（供 CLI 负向测试断言 JSON 错误串）。
 * cli_capture_begin 返回 1=已重定向，0=失败；cli_capture_end 恢复
 * stdout 并读回内容。仅单测用；重定向期间的 CHECK 输出不受影响
 * （断言都在恢复后执行）。 */
static int g_cli_cap_saved = -1;
static char g_cli_cap_path[256];
static int cli_capture_begin(void) {
    g_cli_cap_saved = dup(STDOUT_FILENO);
    if (g_cli_cap_saved < 0) return 0;
    snprintf(g_cli_cap_path, sizeof(g_cli_cap_path), "/tmp/lea-cli-cap-%ld.txt", (long)getpid());
    int fd = open(g_cli_cap_path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (fd < 0) { close(g_cli_cap_saved); g_cli_cap_saved = -1; return 0; }
    fflush(stdout);
    if (dup2(fd, STDOUT_FILENO) < 0) { close(fd); close(g_cli_cap_saved); g_cli_cap_saved = -1; return 0; }
    close(fd);
    return 1;
}
static int cli_capture_end(char *out, size_t out_size) {
    fflush(stdout);
    if (g_cli_cap_saved < 0) return 0;
    if (dup2(g_cli_cap_saved, STDOUT_FILENO) < 0) return 0;
    close(g_cli_cap_saved);
    g_cli_cap_saved = -1;
    FILE *f = fopen(g_cli_cap_path, "r");
    if (!f) return 0;
    size_t n = fread(out, 1, out_size - 1, f);
    out[n] = '\0';
    fclose(f);
    unlink(g_cli_cap_path);
    return 1;
}

/* 构造一个有效信封（除可覆盖字段外均合法）。v2：version 2＋grant_epoch。 */
static void make_envelope_ge(char *out, size_t out_size, long long now,
                          const char *command, const char *params,
                          long long binding_epoch, long long grant_epoch, const char *device_id,
                          const char *account_id, const char *idem_key,
                          const char *nonce, const char *request_id,
                          const char *signature) {
    snprintf(out, out_size,
             "{\"version\":2,\"request_id\":\"%s\",\"batch_id\":\"batch-0001\","
             "\"seq\":1,\"device_id\":\"%s\",\"account_id\":\"%s\","
             "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":%lld,"
             "\"grant_epoch\":%lld,"
             "\"nonce\":\"%s\",\"issued_at\":%lld,\"expires_at\":%lld,"
             "\"idempotency_key\":\"%s\",\"command\":\"%s\",\"params\":%s,"
             "\"timeout_ms\":5000,\"signature\":\"%s\"}",
             request_id, device_id, account_id, binding_epoch, grant_epoch,
             nonce, now, now + 60, idem_key, command,
             params ? params : "{}", signature);
}
static void make_envelope(char *out, size_t out_size, long long now,
                          const char *command, const char *params,
                          long long binding_epoch, const char *device_id,
                          const char *account_id, const char *idem_key,
                          const char *nonce, const char *request_id,
                          const char *signature) {
    make_envelope_ge(out, out_size, now, command, params, binding_epoch, 1,
                     device_id, account_id, idem_key, nonce, request_id, signature);
}

/* 构造一张有效票据（除可覆盖字段外均合法）。grant_raw／scopes_raw／
 * lease_raw 为 NULL 时用默认值；scopes_raw 为 NULL 表示缺失该字段。 */
static void make_ticket(char *out, size_t out_size,
                        const char *grant_raw, const char *scopes_raw,
                        const char *lease_raw, int omit_expires) {
    char scopes_part[600] = { 0 }, lease_part[256] = { 0 }, exp_part[64] = { 0 };
    if (scopes_raw) snprintf(scopes_part, sizeof(scopes_part), "\"scopes\":%s,", scopes_raw);
    if (lease_raw) snprintf(lease_part, sizeof(lease_part), "\"lease_id\":%s,", lease_raw);
    if (!omit_expires) snprintf(exp_part, sizeof(exp_part), "\"expires_at\":1780086400,");
    snprintf(out, out_size,
             "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
             "\"grant_epoch\":1,\"grant_muse_execute\":%s,%s%s%s"
             "\"ticket_signature\":\"TEST-UNSIGNED\"}",
             grant_raw ? grant_raw : "1", scopes_part, lease_part, exp_part);
}

static void active_binding(lea_binding_t *b, long long epoch, int grant,
                           const char *scopes) {
    lea_binding_init(b);
    b->state = LEA_BIND_ACTIVE;
    snprintf(b->account_id, sizeof(b->account_id), "alice");
    snprintf(b->device_id, sizeof(b->device_id), "node-1");
    b->epoch = epoch;
    b->grant_epoch = 1;
    b->grant_muse_execute = grant;
    snprintf(b->scopes, sizeof(b->scopes), "%s", scopes ? scopes : "");
    b->expires_at = 0;
}

/* CAS 测试钩子：第一次调用时把文件全量替换为 [A,D]（模拟 H21 直写
 * 落在 merge 基线读之后、写前重读之前），之后不再触发。
 * 仅在定义 LEA_TEST_HOOKS 时编译（见 lea_state.h）。 */
#ifdef LEA_TEST_HOOKS
static int g_cas_hook_fired = 0;
static void cas_hook(const char *path) {
    if (g_cas_hook_fired) return;
    g_cas_hook_fired = 1;
    const char *hd[] = { "k_aaa1111111", "k_ddd4444444" };
    lea_revoked_write(path, hd, 2);
}

/* 世代合并最终重读测试钩子：第 2 次调用时把文件全量替换为 [A]（模拟
 * 陈旧 H21 直写落在写盘与世代推进之间），其余调用无操作。调用序：
 * 第 1 次＝内层写前重读前，第 2 次＝世代推进后、最终重读前。 */
static int g_gen_hook_calls = 0;
static void gen_hook(const char *path) {
    g_gen_hook_calls++;
    if (g_gen_hook_calls != 2) return;
    const char *hd[] = { "k_aaa1111111" };
    lea_revoked_write(path, hd, 1);
}

/* R2 交错钩子：第 2 次调用（世代推进后）按模式模拟他方写盘：
 * 模式 1＝只把世代文件推到 9（更新推送的世代写已到、表写未到）；
 * 模式 2＝只把世代文件回退到 2（陈旧推送回退了世代）；
 * 模式 3＝世代推到 9 且把表覆盖为 [A]（更新推送世代已到＋陈旧推送
 * 覆盖了表——R2-2.1 反例：旧写法第 2 轮入口即判 stale 而不重合并）。 */
static int g_gen_interleave_mode = 0;
static void gen_interleave_hook(const char *path) {
    g_gen_hook_calls++;
    if (g_gen_hook_calls != 2) return;
    char gf[512];
    if (!lea_revoked_gen_path(path, gf, sizeof(gf))) return;
    if (g_gen_interleave_mode == 1) {
        lea_revoked_generation_write(gf, 9);
    } else if (g_gen_interleave_mode == 2) {
        lea_revoked_generation_write(gf, 2);
    } else if (g_gen_interleave_mode == 3) {
        lea_revoked_generation_write(gf, 9);
        const char *hd[] = { "k_aaa1111111" };
        lea_revoked_write(path, hd, 1);
    }
}
#endif

/* F-01 测试小助手：写原始文件内容（不走 lea_revoked_write，才能造出
 * 损坏快照）。 */
static int f01_write_raw(const char *path, const char *data, size_t len) {
    FILE *f = fopen(path, "wb");
    if (!f) return 0;
    int ok = 1;
    if (len > 0 && fwrite(data, 1, len, f) != len) ok = 0;
    if (fclose(f) != 0) ok = 0;
    return ok;
}
static int f01_write_text(const char *path, const char *text) {
    return f01_write_raw(path, text, strlen(text));
}

int main(void) {
    long long now = (long long)time(NULL);
    char env_buf[8192];
    lea_envelope_t env;

    /* ---------- SHA-256 已知向量 ---------- */
    {
        char hex[65];
        lea_sha256_hex((const unsigned char *)"", 0, hex);
        CHECK_STR_EQ(hex, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "sha256-empty");
        lea_sha256_hex((const unsigned char *)"abc", 3, hex);
        CHECK_STR_EQ(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256-abc");
        lea_sha256_hex((const unsigned char *)"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 56, hex);
        CHECK_STR_EQ(hex, "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "sha256-56byte");
        /* 文件 hash：qf-agent-heal.ps1（与 whitelist.h 一致；用宏钉死，
         * 脚本改动后 hash 变也不用再改测试，与下面的 USH 测试同款）。 */
        char fhex[65] = { 0 };
        const char *heal = "../../qf-agent-heal.ps1";
        if (access(heal, R_OK) == 0) {
            CHECK(lea_sha256_file_hex(heal, fhex), "sha256-file-readable");
            CHECK_STR_EQ(fhex, W_HEAL_PS1_SHA256,
                         "sha256-heal-ps1-matches-whitelist");
        } else {
            printf("SKIP sha256-file tests (qf-agent-heal.ps1 not found at %s)\n", heal);
        }
        /* H16：app.open 白名单——发版 QFUserHelper.exe 的 hash 须与 whitelist.h
         * 的 W_USH_EXE_SHA256 一致（USH 重编后须重跑 gen_whitelist.py）。 */
        {
            char uhex[65] = { 0 };
            const char *ush = "../../ush/QFUserHelper.exe";
            if (access(ush, R_OK) == 0) {
                CHECK(lea_sha256_file_hex(ush, uhex), "sha256-ush-file-readable");
                CHECK_STR_EQ(uhex, W_USH_EXE_SHA256,
                             "sha256-ush-exe-matches-whitelist");
            } else {
                printf("SKIP sha256-ush test (QFUserHelper.exe not found at %s)\n", ush);
            }
        }
    }

    /* ---------- Base64 ---------- */
    {
        char b64[64];
        unsigned char raw[64];
        CHECK(lea_b64_encode((const unsigned char *)"hello", 5, b64, sizeof(b64)) == 8, "b64-encode-len");
        CHECK_STR_EQ(b64, "aGVsbG8=", "b64-encode-hello");
        CHECK(lea_b64_decode("aGVsbG8=", raw, sizeof(raw)) == 5, "b64-decode-len");
        CHECK(memcmp(raw, "hello", 5) == 0, "b64-decode-hello");
        CHECK(lea_b64_decode("!!!", raw, sizeof(raw)) == -1, "b64-decode-invalid");
        CHECK(lea_b64url_decode("aGVsbG8", raw, sizeof(raw)) == 5, "b64url-decode-no-pad");
    }

    /* ---------- 协议解析：有效信封 ---------- */
    make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node-1",
                  "alice", "idem-key-0001", "nonce-00001", "req-0000001", "TEST-UNSIGNED");
    CHECK(lea_parse_envelope(env_buf, now, &env), "parse-valid-envelope");
    CHECK(env.valid && env.binding_epoch == 3 && strcmp(env.command, "sys.info") == 0,
          "parse-fields");
    CHECK(lea_effective_timeout_ms(&env) == 5000, "timeout-from-envelope");

    /* 默认超时：无 timeout_ms 时用命令默认值。 */
    {
        char e2[4096];
        snprintf(e2, sizeof(e2),
                 "{\"version\":2,\"request_id\":\"req-0000002\",\"seq\":1,\"device_id\":\"node-1\","
                 "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                 "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00002\",\"issued_at\":%lld,"
                 "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0002\","
                 "\"command\":\"script.run\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                 now, now + 60);
        CHECK(lea_parse_envelope(e2, now, &env), "parse-no-timeout");
        CHECK(lea_effective_timeout_ms(&env) == 30000, "timeout-default-script-30s");
        CHECK(lea_command_is_dangerous(&env), "script-run-is-dangerous");
        CHECK(!lea_command_is_dangerous(&(lea_envelope_t){ .command = "ui.click", .params_raw = "{}" }),
              "ui-click-plain-not-dangerous");
        lea_envelope_t d = { 0 };
        snprintf(d.command, sizeof(d.command), "ui.click");
        snprintf(d.params_raw, sizeof(d.params_raw), "{\"dangerous\":true}");
        CHECK(lea_command_is_dangerous(&d), "ui-click-dangerous-flag");
    }

    /* ---------- 协议解析：失败 ---------- */
    {
        char bad[8192];
        /* 版本错误：v2-only，version 2→1 即拒绝 */
        snprintf(bad, sizeof(bad), "%s", env_buf);
        char *v = strstr(bad, "\"version\":2");
        if (v) v[10] = '1';
        CHECK(!lea_parse_envelope(bad, now, &env) && strcmp(env.error, "QFR_LEA_BAD_ENVELOPE") == 0,
              "parse-bad-version");
        /* 版本错误：version 2→3 即拒绝 */
        snprintf(bad, sizeof(bad), "%s", env_buf);
        v = strstr(bad, "\"version\":2");
        if (v) v[10] = '3';
        CHECK(!lea_parse_envelope(bad, now, &env) && strcmp(env.error, "QFR_LEA_BAD_ENVELOPE") == 0,
              "parse-bad-version-3");
        /* 未知命令 */
        make_envelope(bad, sizeof(bad), now, "rm.everything", "{}", 3, "node-1",
                      "alice", "idem-key-0003", "nonce-00003", "req-0000003", "TEST-UNSIGNED");
        CHECK(!lea_parse_envelope(bad, now, &env), "parse-unknown-command");
        /* 时间窗超 60s */
        snprintf(bad, sizeof(bad),
                 "{\"version\":2,\"request_id\":\"req-0000004\",\"seq\":1,\"device_id\":\"node-1\","
                 "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                 "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00004\",\"issued_at\":%lld,"
                 "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0004\","
                 "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                 now, now + 61);
        CHECK(!lea_parse_envelope(bad, now, &env) && strcmp(env.error, "QFR_REPLAY_DETECTED") == 0,
              "parse-expires-window-gt-60s");
        /* 过期信封 */
        snprintf(bad, sizeof(bad),
                 "{\"version\":2,\"request_id\":\"req-0000005\",\"seq\":1,\"device_id\":\"node-1\","
                 "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                 "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00005\",\"issued_at\":%lld,"
                 "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0005\","
                 "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                 now - 120, now - 60);
        CHECK(!lea_parse_envelope(bad, now, &env), "parse-expired-envelope");
        /* timeout_ms 超上限（script.run 上限 300000） */
        snprintf(bad, sizeof(bad),
                 "{\"version\":2,\"request_id\":\"req-0000006\",\"seq\":1,\"device_id\":\"node-1\","
                 "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                 "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00006\",\"issued_at\":%lld,"
                 "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0006\","
                 "\"command\":\"script.run\",\"params\":{},\"timeout_ms\":999999,"
                 "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
        CHECK(!lea_parse_envelope(bad, now, &env), "parse-timeout-over-max");
        /* 缺 idempotency_key */
        snprintf(bad, sizeof(bad),
                 "{\"version\":2,\"request_id\":\"req-0000007\",\"seq\":1,\"device_id\":\"node-1\","
                 "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                 "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00007\",\"issued_at\":%lld,"
                 "\"expires_at\":%lld,\"command\":\"sys.info\",\"params\":{},"
                 "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
        CHECK(!lea_parse_envelope(bad, now, &env), "parse-missing-idempotency-key");
    }

    /* ---------- F-02：v1 拒绝／grant_epoch 必填／严格表示／未知与重复字段 ---------- */
    {
        char f02[8192];
        /* 完整 v1 信封（version 1、无 grant_epoch）→ 拒绝。 */
        snprintf(f02, sizeof(f02),
                 "{\"version\":1,\"request_id\":\"req-f02-01\",\"batch_id\":\"batch-0001\","
                 "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                 "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,"
                 "\"nonce\":\"nonce-f0201\",\"issued_at\":%lld,\"expires_at\":%lld,"
                 "\"idempotency_key\":\"idem-f02-01\",\"command\":\"sys.info\",\"params\":{},"
                 "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
        CHECK(!lea_parse_envelope(f02, now, &env) && strcmp(env.error, "QFR_LEA_BAD_ENVELOPE") == 0,
              "f02-v1-envelope-rejected");
        /* v2 信封缺 grant_epoch → 拒绝（不得缺省为 0）。 */
        snprintf(f02, sizeof(f02),
                 "{\"version\":2,\"request_id\":\"req-f02-02\",\"batch_id\":\"batch-0001\","
                 "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                 "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,"
                 "\"nonce\":\"nonce-f0202\",\"issued_at\":%lld,\"expires_at\":%lld,"
                 "\"idempotency_key\":\"idem-f02-02\",\"command\":\"sys.info\",\"params\":{},"
                 "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
        CHECK(!lea_parse_envelope(f02, now, &env) && strcmp(env.error_detail, "grant_epoch") == 0,
              "f02-missing-grant-epoch-rejected");
        /* grant_epoch 非法表示一律拒绝：前导零／负数／加号／字符串／小数／超 2^53-1。 */
        const char *bad_ge[] = {
            "\"grant_epoch\":01", "\"grant_epoch\":-1", "\"grant_epoch\":+1",
            "\"grant_epoch\":\"1\"", "\"grant_epoch\":1.0",
            "\"grant_epoch\":9007199254740992", "\"grant_epoch\":9223372036854775807",
            "\"grant_epoch\":18446744073709551615",
        };
        for (int i = 0; i < 8; i++) {
            snprintf(f02, sizeof(f02),
                     "{\"version\":2,\"request_id\":\"req-f02-1%d\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,%s,"
                     "\"nonce\":\"nonce-f021%d\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-f02-1%d\",\"command\":\"sys.info\",\"params\":{},"
                     "\"signature\":\"TEST-UNSIGNED\"}",
                     i, bad_ge[i], i, now, now + 60, i);
            char tname[64];
            snprintf(tname, sizeof(tname), "f02-grant-epoch-bad-form-%d", i);
            CHECK(!lea_parse_envelope(f02, now, &env), tname);
        }
        /* grant_epoch 边界合法值：0、1、2^53-1 均解析通过。 */
        const char *ok_ge[] = { "0", "1", "9007199254740991" };
        for (int i = 0; i < 3; i++) {
            snprintf(f02, sizeof(f02),
                     "{\"version\":2,\"request_id\":\"req-f02-2%d\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":%s,"
                     "\"nonce\":\"nonce-f022%d\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-f02-2%d\",\"command\":\"sys.info\",\"params\":{},"
                     "\"signature\":\"TEST-UNSIGNED\"}",
                     i, ok_ge[i], i, now, now + 60, i);
            char tname[64];
            snprintf(tname, sizeof(tname), "f02-grant-epoch-ok-%s", ok_ge[i]);
            CHECK(lea_parse_envelope(f02, now, &env), tname);
        }
        /* 未知顶层字段 → 拒绝；重复 grant_epoch → 拒绝；重复 version → 拒绝。 */
        make_envelope(f02, sizeof(f02), now, "sys.info", "{}", 3, "node-1",
                      "alice", "idem-f02-30", "nonce-f0230", "req-f02-30", "TEST-UNSIGNED");
        {
            char unk[8192];
            size_t n = strlen(f02);
            snprintf(unk, sizeof(unk), "%.*s,\"evil\":1}", (int)n - 1, f02);
            CHECK(!lea_parse_envelope(unk, now, &env), "f02-unknown-field-rejected");
        }
        {
            char dup[8192];
            snprintf(dup, sizeof(dup),
                     "{\"version\":2,\"version\":2,\"request_id\":\"req-f02-31\",\"seq\":1,"
                     "\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-f0231\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-f02-31\",\"command\":\"sys.info\",\"params\":{},"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(!lea_parse_envelope(dup, now, &env), "f02-duplicate-version-rejected");
        }
        {
            char dup[8192];
            snprintf(dup, sizeof(dup),
                     "{\"version\":2,\"request_id\":\"req-f02-32\",\"seq\":1,"
                     "\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,"
                     "\"grant_epoch\":1,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-f0232\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-f02-32\",\"command\":\"sys.info\",\"params\":{},"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(!lea_parse_envelope(dup, now, &env), "f02-duplicate-grant-epoch-rejected");
        }
        /* 嵌套遮蔽：params 内含 grant_epoch 不得被当作顶层值（顶层缺失即拒）。 */
        {
            char sh[8192];
            snprintf(sh, sizeof(sh),
                     "{\"version\":2,\"request_id\":\"req-f02-33\",\"seq\":1,"
                     "\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,"
                     "\"nonce\":\"nonce-f0233\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-f02-33\",\"command\":\"sys.info\","
                     "\"params\":{\"grant_epoch\":1},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(sh, now, &env), "f02-nested-grant-epoch-not-accepted");
        }
        /* 合法 v2 信封解析后 grant_epoch 字段值正确。 */
        make_envelope_ge(f02, sizeof(f02), now, "sys.info", "{}", 3, 7, "node-1",
                         "alice", "idem-f02-34", "nonce-f0234", "req-f02-34", "TEST-UNSIGNED");
        CHECK(lea_parse_envelope(f02, now, &env) && env.version == 2 && env.grant_epoch == 7,
              "f02-parse-grant-epoch-value");
    }

    /* ---------- 签名验签（真实 Ed25519；测试向量见
     * ~/workspace/qfremote/local-agent/evidence-ed25519-20261111/
     * gen_test_vectors.py，测试密钥种子 bytes(range(32))，仅测试用） ---------- */
    {
        char reason[128] = { 0 };
        /* 格式错误的签名一律拒绝（与公钥配置无关） */
        CHECK(!lea_verify_envelope_signature("short", "", reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature-format") == 0, "sig-malformed-rejected");
        CHECK(!lea_sig_format_ok("short"), "sig-format-short");
        /* 64 字节签名的 base64url（86 字符）格式合理 */
        char sig86[92];
        memset(sig86, 'A', 86);
        sig86[86] = '\0';
        CHECK(lea_sig_format_ok(sig86), "sig-format-86-ok");
        /* 标准 base64（88 字符，含 '/'）格式同样合理：服务端签发即此编码 */
        CHECK(lea_sig_format_ok("h9REmhvldwQHXzecimBOhiQREyydn6w/U2tyQBUB2stjppZLPn6cbnzyDGnQGZKqnrjRcFBGrAr/Aeoa8bN4Aw=="),
              "sig-format-std-b64-ok");
        /* 混用两种字母表（既含 '/' 又含 '_'）即格式错误 */
        CHECK(!lea_sig_format_ok("h9REmhvldwQHXzecimBOhiQREyydn6w/U2tyQBUB2stjppZLPn6cbnzyDGnQGZKqnrjRcFBGrAr_Aeoa8bN4Aw"),
              "sig-format-mixed-alphabet-rejected");
#ifdef LEA_SERVER_PUBKEY_HEX
        /* ---- 真实验签（测试公钥已编入） ---- */
        CHECK(lea_server_pubkey_hex() != NULL &&
              strcmp(lea_server_pubkey_hex(),
                     "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8") == 0,
              "sig-test-pubkey-configured");
        /* RC-01：服务端公钥指纹（JS↔C 交叉核对——node 对同一测试公钥
         * 算出 ff73a0647bbc29aa：32 字节 → 标准 base64 → SHA-256 前 16 位）。 */
        {
            char fp[17] = { 0 };
            CHECK(lea_server_pubkey_fingerprint(fp) == 1, "rc01-fingerprint-ok");
            CHECK_STR_EQ(fp, "ff73a0647bbc29aa", "rc01-fingerprint-matches-js");
        }
        /* 信封规范串（CANONICAL-SIGNING-V2.md §2.1 测试向量），测试私钥所签。
         * F-02：20 行完整规范串（含 job_id／mode／deadline_ms 缺省行），
         * 签名由测试密钥（种子 bytes(range(32))，仅测试用）重签。 */
        const char *env_canonical =
            "qfr-lea-envelope-v2\n2\nreq-0000001\nbatch-0001\n1\nnode-1\nalice\n"
            "key-abc12345\n3\n1\nnonce-00001\n1780000000\n1780000060\nidem-key-0001\n"
            "ui.click\n43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777\n5000\n\n\n0";
        /* base64url 形式 */
        CHECK(lea_verify_envelope_signature("pw55vlGLGYB8gmGxEPSgmt6W1cusgGJhoFHAvry4W8VdKhJzgsZsA4rexv0ijFqERb11X1Wb-rFa4BeJFvVZDg",
                                            env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "sig-env-valid-b64url");
        /* 标准 base64 形式（服务端实际签发编码，含 '/'） */
        CHECK(lea_verify_envelope_signature("pw55vlGLGYB8gmGxEPSgmt6W1cusgGJhoFHAvry4W8VdKhJzgsZsA4rexv0ijFqERb11X1Wb+rFa4BeJFvVZDg==",
                                            env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "sig-env-valid-std-b64");
        /* 篡改规范串（timeout 5000→5001）→ 拒绝 */
        CHECK(!lea_verify_envelope_signature("pw55vlGLGYB8gmGxEPSgmt6W1cusgGJhoFHAvry4W8VdKhJzgsZsA4rexv0ijFqERb11X1Wb-rFa4BeJFvVZDg",
                                             "qfr-lea-envelope-v2\n2\nreq-0000001\nbatch-0001\n1\nnode-1\nalice\n"
                                             "key-abc12345\n3\n1\nnonce-00001\n1780000000\n1780000060\nidem-key-0001\n"
                                             "ui.click\n43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777\n5001\n\n\n0",
                                             reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-env-tampered-canonical-rejected");
        /* 篡改规范串（grant_epoch 1→2）→ 拒绝 */
        CHECK(!lea_verify_envelope_signature("pw55vlGLGYB8gmGxEPSgmt6W1cusgGJhoFHAvry4W8VdKhJzgsZsA4rexv0ijFqERb11X1Wb-rFa4BeJFvVZDg",
                                             "qfr-lea-envelope-v2\n2\nreq-0000001\nbatch-0001\n1\nnode-1\nalice\n"
                                             "key-abc12345\n3\n2\nnonce-00001\n1780000000\n1780000060\nidem-key-0001\n"
                                             "ui.click\n43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777\n5000\n\n\n0",
                                             reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-env-tampered-grant-epoch-rejected");
        /* 篡改签名（末字符 g→A：改末字节低 2 位；注意 g→h 只动填充位，字节不变）→ 拒绝 */
        CHECK(!lea_verify_envelope_signature("pw55vlGLGYB8gmGxEPSgmt6W1cusgGJhoFHAvry4W8VdKhJzgsZsA4rexv0ijFqERb11X1Wb-rFa4BeJFvVZDA",
                                             env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-env-tampered-sig-rejected");
        /* 另一把密钥所签 → 拒绝 */
        CHECK(!lea_verify_envelope_signature("h7Wrr8EHG4BUqAoB_zGzFZuIBfAl8H9UzbhpUKCUNennaUcXPP4fsDjAQZJqUTuTVysBqT886HX6GajGbOwYCg",
                                             env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-env-wrong-key-rejected");
        /* 格式合理但随机（86 个 'A'）→ 拒绝 */
        CHECK(!lea_verify_envelope_signature(sig86, env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-env-random-rejected");
        /* 票据签名（CANONICAL-SIGNING-V1.md §3.3 测试向量） */
        const char *ticket_canonical =
            "qfr-lea-ticket-v1\nalice\nnode-1\n3\n1\n1\nmuse.execute\n"
            "lease-0123456789abcdef\n1780086400";
        CHECK(lea_verify_ticket_signature("eNnL8IF32UOK4dunaNH5rZTIP0D9SpuoL9gxm2U6ZGbSOlw9uQY2W1FXI3PJ3nA0E_rVev3myRxDErIqepBWBg",
                                          ticket_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "sig-ticket-valid");
        /* 票据签名用于信封串 → 拒绝（交叉） */
        CHECK(!lea_verify_ticket_signature("eNnL8IF32UOK4dunaNH5rZTIP0D9SpuoL9gxm2U6ZGbSOlw9uQY2W1FXI3PJ3nA0E_rVev3myRxDErIqepBWBg",
                                           env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "bad-signature") == 0, "sig-ticket-on-env-rejected");
#ifdef LEA_TEST_UNSIGNED
        CHECK(lea_verify_envelope_signature("TEST-UNSIGNED", env_canonical, reason, sizeof(reason)) &&
              strcmp(reason, "test-only-unsigned-accepted") == 0,
              "sig-test-unsigned-accepted-in-test-build");
#else
        CHECK(!lea_verify_envelope_signature("TEST-UNSIGNED", env_canonical, reason, sizeof(reason)),
              "sig-test-unsigned-rejected-in-strict-build");
#endif
#else
        /* ---- 占位（未编入公钥，fail-closed） ---- */
        CHECK(lea_server_pubkey_hex() == NULL, "sig-pubkey-not-configured");
        /* RC-01：无公钥时指纹算不出（握手永不完成，fail-closed）。 */
        {
            char fp[17] = { 0 };
            CHECK(lea_server_pubkey_fingerprint(fp) == 0 && fp[0] == '\0', "rc01-fingerprint-no-pubkey-fail-closed");
        }
        CHECK(!lea_verify_envelope_signature(sig86, "canonical", reason, sizeof(reason)) &&
              strcmp(reason, "ed25519-pubkey-not-configured") == 0,
              "sig-wellformed-but-no-pubkey-fail-closed");
#ifdef LEA_TEST_UNSIGNED
        CHECK(lea_verify_envelope_signature("TEST-UNSIGNED", "canonical", reason, sizeof(reason)) &&
              strcmp(reason, "test-only-unsigned-accepted") == 0,
              "sig-test-unsigned-accepted-in-test-build");
#else
        CHECK(!lea_verify_envelope_signature("TEST-UNSIGNED", "canonical", reason, sizeof(reason)),
              "sig-test-unsigned-rejected-in-strict-build");
#endif
#endif
    }


    /* ---------- 登录证明（v3 P0-4／B3） ---------- */
    /* 测试向量：测试密钥种子 bytes(range(32))，与签名验签节同源；
     * 规范串 qfr-lea-login-v1\nff73a0647bbc29aa\nqftest20261114d\n
     * test-device-001\n1794940000\n1794940120；now 取 1794940060
     * （签发后 60 秒、过期前 60 秒）。 */
    {
        char reason[128] = { 0 };
        const long long now = 1794940060LL;
        const char *proof_valid =
            "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
            "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
            "\"issued_at\":1794940000,\"expires_at\":1794940120,"
            "\"signature\":\"l-XQWzA5WpY7qs167VQD_LaLtdhpOapgxIfc-MqQbyIYvXhChqDw19A_zjJ4Ci7iNpRxv7HeI8qLTSNRqSIuDQ\"}";
        const char *proof_attacker =
            "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
            "\"account_id\":\"attacker\",\"device_id\":\"test-device-001\","
            "\"issued_at\":1794940000,\"expires_at\":1794940120,"
            "\"signature\":\"0IauHPix62ay0Yi7MObGpjP0NYT5rlyfFA_gogR8TUCSjN3XxA07fTUgkayky695mTIXqXHP4Ph_B4Ec2ST-BQ\"}";
        /* 规范串逐字节一致（服务端 lea-core issueLoginAttestation 同串） */
        {
            char canonical[1024] = { 0 };
            CHECK(lea_login_proof_canonical("ff73a0647bbc29aa", "qftest20261114d",
                                            "test-device-001", 1794940000LL, 1794940120LL,
                                            canonical, sizeof(canonical)),
                  "proof-canonical-ok");
            CHECK_STR_EQ(canonical,
                         "qfr-lea-login-v1\nff73a0647bbc29aa\nqftest20261114d\ntest-device-001\n1794940000\n1794940120",
                         "proof-canonical-matches");
            /* 规范串字段歧义字符即拒（\n 在 id 里） */
            CHECK(!lea_login_proof_canonical("ff73a0647bbc29aa", "a\nb",
                                             "test-device-001", 1794940000LL, 1794940120LL,
                                             canonical, sizeof(canonical)),
                  "proof-canonical-newline-rejected");
            /* key_id 形状不对即拒 */
            CHECK(!lea_login_proof_canonical("FF73A0647BBC29AA", "qftest20261114d",
                                             "test-device-001", 1794940000LL, 1794940120LL,
                                             canonical, sizeof(canonical)),
                  "proof-canonical-uppercase-keyid-rejected");
        }
        /* 解析：缺字段即拒 */
        {
            lea_login_proof_t p;
            CHECK(lea_parse_login_proof(proof_valid, &p) &&
                  strcmp(p.account_id, "qftest20261114d") == 0 &&
                  p.issued_at == 1794940000LL && p.expires_at == 1794940120LL,
                  "proof-parse-ok");
            CHECK(!lea_parse_login_proof(
                      "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
                      "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                      "\"issued_at\":1794940000,\"expires_at\":1794940120}",
                      &p),
                  "proof-parse-missing-signature-rejected");
        }
        /* 空证明／缺失即 login-proof-missing（reason 初始值亦然） */
        CHECK(!lea_verify_login_proof("", "qftest20261114d", "test-device-001",
                                      now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-missing") == 0, "proof-empty-missing");
        CHECK(!lea_verify_login_proof(NULL, "qftest20261114d", "test-device-001",
                                      now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-missing") == 0, "proof-null-missing");
        /* 版本不对即 login-proof-invalid */
        CHECK(!lea_verify_login_proof(
                  "{\"version\":\"qfr-lea-login-v2\",\"key_id\":\"ff73a0647bbc29aa\","
                  "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                  "\"issued_at\":1794940000,\"expires_at\":1794940120,"
                  "\"signature\":\"l-XQWzA5WpY7qs167VQD_LaLtdhpOapgxIfc-MqQbyIYvXhChqDw19A_zjJ4Ci7iNpRxv7HeI8qLTSNRqSIuDQ\"}",
                  "qftest20261114d", "test-device-001", now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-invalid") == 0, "proof-wrong-version-invalid");
        /* 过期：now = expires + 61（偏差容忍 60 秒已耗尽） */
        CHECK(!lea_verify_login_proof(proof_valid, "qftest20261114d", "test-device-001",
                                      1794940181LL, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-expired") == 0, "proof-expired-rejected");
        /* 超前签发：issued_at > now + 60 */
        CHECK(!lea_verify_login_proof(proof_valid, "qftest20261114d", "test-device-001",
                                      1794939939LL, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-expired") == 0, "proof-issued-in-future-rejected");
        /* 有效期超上限（300 秒）：改 expires_at 为 issued + 301，签名仍是
         * 原串的——时效检查先于验签，故 reason 必为 expired 而非 bad-signature。 */
        CHECK(!lea_verify_login_proof(
                  "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
                  "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                  "\"issued_at\":1794940000,\"expires_at\":1794940301,"
                  "\"signature\":\"l-XQWzA5WpY7qs167VQD_LaLtdhpOapgxIfc-MqQbyIYvXhChqDw19A_zjJ4Ci7iNpRxv7HeI8qLTSNRqSIuDQ\"}",
                  "qftest20261114d", "test-device-001", now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-expired") == 0, "proof-ttl-too-long-rejected");
#ifdef LEA_SERVER_PUBKEY_HEX
        /* ---- 真实验签（测试公钥已编入） ---- */
        CHECK(lea_verify_login_proof(proof_valid, "qftest20261114d", "test-device-001",
                                     now, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "proof-valid-verified");
        /* 标准 base64 形式签名同样验过（服务端签发编码） */
        CHECK(lea_verify_login_proof(
                  "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
                  "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                  "\"issued_at\":1794940000,\"expires_at\":1794940120,"
                  "\"signature\":\"l+XQWzA5WpY7qs167VQD/LaLtdhpOapgxIfc+MqQbyIYvXhChqDw19A/zjJ4Ci7iNpRxv7HeI8qLTSNRqSIuDQ==\"}",
                  "qftest20261114d", "test-device-001", now, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "proof-valid-std-b64-verified");
        /* 攻击者证明（account=attacker，用攻击者账号签过）对声称账号
         * qftest20261114d → mismatch（B3：已登录 A 的客户端不得宣称登录了 B）。 */
        CHECK(!lea_verify_login_proof(proof_attacker, "qftest20261114d", "test-device-001",
                                      now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-mismatch") == 0, "proof-attacker-account-mismatch");
        /* 同一证明对攻击者自己的声称账号即验过（证明本身合法，错在声称）。 */
        CHECK(lea_verify_login_proof(proof_attacker, "attacker", "test-device-001",
                                     now, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "proof-attacker-self-verified");
        /* 有效证明配攻击者签名（规范串被换账号）→ bad-signature。 */
        CHECK(!lea_verify_login_proof(
                  "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"ff73a0647bbc29aa\","
                  "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                  "\"issued_at\":1794940000,\"expires_at\":1794940120,"
                  "\"signature\":\"0IauHPix62ay0Yi7MObGpjP0NYT5rlyfFA_gogR8TUCSjN3XxA07fTUgkayky695mTIXqXHP4Ph_B4Ec2ST-BQ\"}",
                  "qftest20261114d", "test-device-001", now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-bad-signature") == 0, "proof-wrong-signature-rejected");
        /* key_id 与本机公钥指纹不符 → mismatch（轮换后旧钥匙证明即拒）。 */
        CHECK(!lea_verify_login_proof(
                  "{\"version\":\"qfr-lea-login-v1\",\"key_id\":\"0000000000000000\","
                  "\"account_id\":\"qftest20261114d\",\"device_id\":\"test-device-001\","
                  "\"issued_at\":1794940000,\"expires_at\":1794940120,"
                  "\"signature\":\"l-XQWzA5WpY7qs167VQD_LaLtdhpOapgxIfc-MqQbyIYvXhChqDw19A_zjJ4Ci7iNpRxv7HeI8qLTSNRqSIuDQ\"}",
                  "qftest20261114d", "test-device-001", now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-mismatch") == 0, "proof-wrong-keyid-mismatch");
        /* 设备错配 → mismatch。 */
        CHECK(!lea_verify_login_proof(proof_valid, "qftest20261114d", "other-device",
                                      now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-mismatch") == 0, "proof-device-mismatch");
#else
        /* ---- 占位（未编入公钥，fail-closed：有效证明亦不可验） ---- */
        CHECK(!lea_verify_login_proof(proof_valid, "qftest20261114d", "test-device-001",
                                      now, reason, sizeof(reason)) &&
              strcmp(reason, "login-proof-unverifiable") == 0, "proof-valid-but-no-pubkey-unverifiable");
#endif
    }

    /* ---------- RC-01：握手状态机（纯函数） ---------- */
    {
        lea_handshake_state_t hs;
        lea_handshake_init(&hs);
        CHECK(!lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 1, 1), "rc01-hs-init-incomplete");
        lea_handshake_mark_complete(&hs, "ff73a0647bbc29aa", 1, 1);
        CHECK(lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 1, 1), "rc01-hs-complete");
        /* 任一 epoch 变化即失效 */
        CHECK(!lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 2, 1), "rc01-hs-binding-epoch-change-invalid");
        CHECK(!lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 1, 2), "rc01-hs-grant-epoch-change-invalid");
        /* 指纹变化（公钥轮换）即失效 */
        CHECK(!lea_handshake_is_complete(&hs, "0000000000000000", 1, 1), "rc01-hs-fp-change-invalid");
        /* 显式失效后须重新标记 */
        lea_handshake_invalidate(&hs);
        CHECK(!lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 1, 1), "rc01-hs-invalidate");
        lea_handshake_mark_complete(&hs, "ff73a0647bbc29aa", 3, 2);
        CHECK(lea_handshake_is_complete(&hs, "ff73a0647bbc29aa", 3, 2), "rc01-hs-remark-complete-new-epochs");
        /* 空指纹永不标记完成（无公钥即 fail-closed） */
        lea_handshake_init(&hs);
        lea_handshake_mark_complete(&hs, "", 1, 1);
        CHECK(!lea_handshake_is_complete(&hs, "", 1, 1), "rc01-hs-empty-fp-never-complete");
        /* params 校验：指纹＋协议版本 2 缺一不可 */
        CHECK(lea_handshake_check_params("ff73a0647bbc29aa", "ff73a0647bbc29aa", 2), "rc01-hs-params-ok");
        CHECK(!lea_handshake_check_params("ff73a0647bbc29aa", "ff73a0647bbc29aa", 1), "rc01-hs-params-downgrade-rejected");
        CHECK(!lea_handshake_check_params("ff73a0647bbc29aa", "0000000000000000", 2), "rc01-hs-params-wrong-fp-rejected");
        CHECK(!lea_handshake_check_params("", "ff73a0647bbc29aa", 2), "rc01-hs-params-no-local-fp-rejected");
        CHECK(!lea_handshake_check_params("ff73a0647bbc29aa", NULL, 2), "rc01-hs-params-null-fp-rejected");
    }

    /* ---------- 重放表 ---------- */
    {
        static lea_replay_t r;
        lea_replay_init(&r);
        CHECK(lea_replay_check_and_add(&r, "req-a", "nonce-a", now), "replay-first-ok");
        CHECK(!lea_replay_check_and_add(&r, "req-a", "nonce-b", now), "replay-same-request-id");
        CHECK(!lea_replay_check_and_add(&r, "req-b", "nonce-a", now), "replay-same-nonce");
        CHECK(lea_replay_check_and_add(&r, "req-c", "nonce-c", now), "replay-other-ok");
        lea_replay_prune(&r, now + 601);
        CHECK(r.count == 0, "replay-prune-after-ttl");
    }

    /* ---------- 绑定状态机 ---------- */
    {
        lea_binding_t b;
        lea_binding_init(&b);
        CHECK(b.state == LEA_BIND_UNBOUND, "bind-init-unbound");
        long long e1 = lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(b.state == LEA_BIND_PENDING && e1 == 1, "bind-login-pending-epoch1");
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 99, 1, 1, "muse.execute", "lease-1", now + 3600, "TEST-UNSIGNED", now),
              "bind-confirm-wrong-epoch");
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1", now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "bind-confirm-active");
        CHECK(lea_binding_has_scope(&b, "muse.execute"), "bind-scope-hit");
        CHECK(!lea_binding_has_scope(&b, "muse.execute.dangerous"), "bind-scope-miss");
        long long e2 = lea_binding_on_login(&b, "bob", "node-1", now);
        CHECK(e2 == 2 && b.state == LEA_BIND_PENDING && b.grant_muse_execute == 0,
              "bind-relogin-revokes-old-epoch-plus-1");
        lea_binding_revoke(&b, now);
        CHECK(b.state == LEA_BIND_UNBOUND && b.epoch == 3, "bind-revoke-unbound-epoch-plus-1");
    }

    /* ---------- H07：同账号重登不升 epoch；H02：票据签名存取与重验 ---------- */
    {
        lea_binding_t b;
        lea_binding_init(&b);
        long long e1 = lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-0123456789abcdef",
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "h07-same-account-setup-active");
        CHECK(strcmp(b.ticket_signature, "TEST-UNSIGNED") == 0, "h02-confirm-stores-signature");
        long long e2 = lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(e2 == e1 && b.state == LEA_BIND_PENDING, "h07-same-account-relogin-keeps-epoch");
        /* 同账号重登后仍可用同一票据确认（epoch 未变） */
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-0123456789abcdef",
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "h07-same-account-reconfirm-active");
#ifdef LEA_TEST_UNSIGNED
        CHECK(lea_binding_verify_ticket(&b), "h02-verify-ticket-ok-test-build");
        /* 占位验签（TEST-UNSIGNED）不看规范串内容，篡改字段测不断言
         * verify——断言规范串本身随授权字段变化（真公钥下验签必失败，
         * 见 canonical-ticket-changes-on-grant-flip）。 */
        {
            char c_before[1024], c_after[1024];
            CHECK(lea_ticket_canonical(b.account_id, b.device_id, b.epoch, b.grant_epoch,
                                       b.grant_muse_execute, b.scopes, b.lease_id, b.expires_at,
                                       c_before, sizeof(c_before)), "h02-canonical-before-builds");
            b.grant_muse_execute = 0; /* 篡改授权字段 */
            CHECK(lea_ticket_canonical(b.account_id, b.device_id, b.epoch, b.grant_epoch,
                                       b.grant_muse_execute, b.scopes, b.lease_id, b.expires_at,
                                       c_after, sizeof(c_after)) &&
                  strcmp(c_before, c_after) != 0, "h02-canonical-changes-on-tampered-grant");
            b.grant_muse_execute = 1;
        }
        CHECK(lea_binding_verify_ticket(&b), "h02-verify-ticket-ok-after-restore");
        b.ticket_signature[0] = '\0'; /* 签名缺失 */
        CHECK(!lea_binding_verify_ticket(&b), "h02-verify-ticket-fails-on-missing-sig");
#else
        CHECK(!lea_binding_verify_ticket(&b), "h02-verify-ticket-fail-closed-strict-build");
#endif
        /* 换号仍升 epoch；登出清签名 */
        lea_binding_on_login(&b, "bob", "node-1", now);
        CHECK(b.epoch == 2 && b.ticket_signature[0] == '\0', "h07-switch-account-bumps-epoch-clears-sig");
        lea_binding_revoke(&b, now);
        CHECK(b.ticket_signature[0] == '\0', "h02-revoke-clears-signature");
    }

    /* ---------- 低项 3：绑定 scopes／lease_id 缓冲与票据同宽 ----------
     * 票据 lea_ticket_t 为 scopes[257]／lease_id[128]，旧绑定
     * lea_binding_t 为 scopes[256]／lease_id[64]，超长字段会被静默截断
     * （重启后 canonical 对不上即丢绑定）。本用例以票据级最大长度确认：
     * 256 字符 scopes 与 127 字符 lease_id 须原样存入绑定。 */
    {
        char scopes_max[257];
        char lease_max[128];
        /* 50 个 "a000".."a049" ＋ ",a05000"：严格升序，共 256 字符。 */
        scopes_max[0] = '\0';
        for (int i = 0; i < 50; i++) {
            char tok[8];
            snprintf(tok, sizeof(tok), "a%03d", i);
            if (i) strcat(scopes_max, ",");
            strcat(scopes_max, tok);
        }
        strcat(scopes_max, ",a05000");
        CHECK(strlen(scopes_max) == 256, "low3-scopes-fixture-256");
        CHECK(lea_validate_scopes_str(scopes_max), "low3-scopes-fixture-valid");
        memset(lease_max, '9', 127);
        memcpy(lease_max, "lease-", 6);
        lease_max[127] = '\0';
        CHECK(strlen(lease_max) == 127, "low3-lease-fixture-127");
        CHECK(lea_validate_id_field(lease_max), "low3-lease-fixture-valid");
        lea_binding_t b;
        lea_binding_init(&b);
        lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, scopes_max, lease_max,
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "low3-confirm-max-length-active");
        CHECK(strcmp(b.scopes, scopes_max) == 0, "low3-scopes-stored-full-256");
        CHECK(strcmp(b.lease_id, lease_max) == 0, "low3-lease-stored-full-127");
        CHECK(lea_binding_has_scope(&b, "a049"), "low3-scope-hit-last-token");
#ifdef LEA_TEST_UNSIGNED
        /* 规范串须随超长字段完整重建（占位验签下只验 canonical 本身能
         * 建成且含完整字段；真公钥下验签才有意义）。 */
        {
            char canon[1024];
            CHECK(lea_ticket_canonical(b.account_id, b.device_id, b.epoch, b.grant_epoch,
                                       b.grant_muse_execute, b.scopes, b.lease_id, b.expires_at,
                                       canon, sizeof(canon)) &&
                  strstr(canon, scopes_max) != NULL && strstr(canon, lease_max) != NULL,
                  "low3-canonical-carries-full-scopes-lease");
            CHECK(lea_binding_verify_ticket(&b), "low3-verify-ticket-ok-max-length");
        }
#endif
    }

    /* ---------- F-05：绑定票据身份须与本机 PENDING 绑定一致 ----------
     * GPT 第二轮审计 F-05（P2，严格阻断项）：旧 lea_binding_confirm 只
     * 查 state／epoch／过期，从不比对票据 account_id／device_id 与本机
     * PENDING 绑定——一张有效签名但属于别的账号／设备的票据（epoch
     * 相同）会被接受并激活绑定，属跨设备票据混用。另堵 expires_at==0
     * 永不过期：租约须 > now 且 ≤ now＋24h＋5min（服务端签发
     * nowSec()＋24h，见 lea-core.js TICKET_TTL_S；5min 为时钟偏差容限）。
     * 拒绝后绑定须仍停在 PENDING（不写授权字段、不激活），以便合法票据
     * 随后仍可确认。 */
    {
        lea_binding_t b;
        lea_binding_init(&b);
        lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(b.state == LEA_BIND_PENDING && b.epoch == 1, "f05-setup-pending");
        /* 错账号（epoch 相同）拒绝，仍 PENDING */
        CHECK(!lea_binding_confirm(&b, "bob", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_PENDING && b.grant_muse_execute == 0,
              "f05-wrong-account-rejected");
        /* 错设备拒绝，仍 PENDING */
        CHECK(!lea_binding_confirm(&b, "alice", "node-2", 1, 1, 1, "muse.execute", "lease-1",
                                   now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_PENDING,
              "f05-wrong-device-rejected");
        /* 空账号／空设备拒绝（永不命中） */
        CHECK(!lea_binding_confirm(&b, "", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   now + 3600, "TEST-UNSIGNED", now),
              "f05-empty-account-rejected");
        CHECK(!lea_binding_confirm(&b, "alice", "", 1, 1, 1, "muse.execute", "lease-1",
                                   now + 3600, "TEST-UNSIGNED", now),
              "f05-empty-device-rejected");
        /* expires_at==0（旧“永不过期”）拒绝 */
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   0, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_PENDING,
              "f05-expires-zero-rejected");
        /* 负数 expires_at 拒绝 */
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   -1, "TEST-UNSIGNED", now),
              "f05-expires-negative-rejected");
        /* 已过期（== now 与 < now）拒绝 */
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   now, "TEST-UNSIGNED", now),
              "f05-expires-now-rejected");
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   now - 3600, "TEST-UNSIGNED", now),
              "f05-expires-past-rejected");
        /* 超长 TTL（24h＋5min＋1s）拒绝 */
        CHECK(!lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                   now + LEA_BINDING_TICKET_MAX_TTL_SEC + 1,
                                   "TEST-UNSIGNED", now),
              "f05-ttl-too-long-rejected");
        /* 合法票据仍通过 */
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "f05-legit-ticket-active");
        /* 上限边界（恰 24h＋5min）通过 */
        lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                  now + LEA_BINDING_TICKET_MAX_TTL_SEC,
                                  "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "f05-max-ttl-boundary-ok");
        /* 票据 device_id 全形 "node//..."，本机绑定裸形：归一后匹配通过 */
        lea_binding_on_login(&b, "alice", "node-1", now);
        CHECK(lea_binding_confirm(&b, "alice", "node//node-1", 1, 1, 1, "muse.execute", "lease-1",
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "f05-full-form-device-id-ok");
        /* 反向：本机绑定全形、票据裸形，同样通过 */
        lea_binding_on_login(&b, "alice", "node//node-1", now);
        CHECK(lea_binding_confirm(&b, "alice", "node-1", 1, 1, 1, "muse.execute", "lease-1",
                                  now + 3600, "TEST-UNSIGNED", now) &&
              b.state == LEA_BIND_ACTIVE, "f05-bare-ticket-full-binding-ok");
    }

    /* ---------- H03：信封插 token 字段 ---------- */
    {
        char out[256];
        CHECK(lea_json_insert_string_field("{\"a\":1}", "ush_token", "abcdef0123456789", out, sizeof(out)) &&
              strcmp(out, "{\"a\":1,\"ush_token\":\"abcdef0123456789\"}") == 0, "insert-field-basic");
        CHECK(lea_json_insert_string_field("{\"a\":\"x\\\"y\"}", "k", "v\"w", out, sizeof(out)) &&
              strcmp(out, "{\"a\":\"x\\\"y\",\"k\":\"v\\\"w\"}") == 0, "insert-field-escapes");
        CHECK(!lea_json_insert_string_field("not json", "k", "v", out, sizeof(out)), "insert-field-rejects-non-object");
        CHECK(!lea_json_insert_string_field("{\"a\":1}", "k", "v", out, 10), "insert-field-rejects-tiny-buffer");
        CHECK(!lea_json_insert_string_field("", "k", "v", out, sizeof(out)), "insert-field-rejects-empty");
    }

    /* ---------- H07 第二轮：login_changed 的 result 格式锁死 ----------
     * main.js 钩子从 result.binding_epoch 取 epoch 去调 rebind；格式一变
     * 钩子就空转。QFRLEA.c 的 login_changed 分支直接调本函数，不再内联
     * snprintf——格式由这里的断言守住。 */
    {
        char out[256];
        CHECK(lea_binding_login_result(42, out, sizeof(out)) &&
              strcmp(out, "{\"binding_state\":\"PENDING\",\"binding_epoch\":42}") == 0,
              "h07-login-result-format");
        CHECK(lea_binding_login_result(0, out, sizeof(out)) &&
              strcmp(out, "{\"binding_state\":\"PENDING\",\"binding_epoch\":0}") == 0,
              "h07-login-result-epoch-zero");
        CHECK(!lea_binding_login_result(1, out, 10), "h07-login-result-rejects-tiny-buffer");
        CHECK(!lea_binding_login_result(1, NULL, sizeof(out)), "h07-login-result-rejects-null");
    }

    /* ---------- 准入各码 ---------- */
    {
        lea_binding_t b;
        char err[64] = { 0 };
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node-1",
                      "alice", "idem-key-1001", "nonce-10001", "req-1000001", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        /* 未绑定 */
        lea_binding_init(&b);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_LEA_NOT_BOUND") == 0, "admit-not-bound");
        /* PENDING（唯一可重试） */
        lea_binding_on_login(&b, "alice", "node-1", now);
        b.epoch = 3;
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_LEA_BINDING_PENDING") == 0 &&
              lea_error_retryable(err), "admit-binding-pending-retryable");
        /* 正常放行 */
        active_binding(&b, 3, 1, "muse.execute,muse.execute.dangerous");
        CHECK(lea_admit(&env, &b, NULL, 0, err, sizeof(err)), "admit-ok");
        /* epoch 不匹配 */
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 2, "node-1",
                      "alice", "idem-key-1002", "nonce-10002", "req-1000002", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_BINDING_CHANGED") == 0, "admit-binding-changed");
        /* F-02：grant_epoch 不匹配 → QFR_GRANT_REVOKED（撤销后重授予，
         * 旧代次信封永不复活；与服务端 admit() 同一条件同一码）。 */
        make_envelope_ge(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, 2, "node-1",
                      "alice", "idem-key-1007", "nonce-10007", "req-1000007", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_GRANT_REVOKED") == 0, "admit-grant-epoch-changed");
        /* F-02：grant_epoch 0 也不放行（ACTIVE 绑定 grant_epoch 恒 ≥1）。 */
        make_envelope_ge(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, 0, "node-1",
                      "alice", "idem-key-1008", "nonce-10008", "req-1000008", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_GRANT_REVOKED") == 0, "admit-grant-epoch-zero-rejected");
        /* F-02：grant_epoch 一致（＝绑定值 1）即通过本项。 */
        make_envelope_ge(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, 1, "node-1",
                      "alice", "idem-key-1009", "nonce-10009", "req-1000009", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(lea_admit(&env, &b, NULL, 0, err, sizeof(err)), "admit-grant-epoch-match-ok");
        /* 设备不匹配 */
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node-2",
                      "alice", "idem-key-1003", "nonce-10003", "req-1000003", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_DEVICE_NOT_WHITELISTED") == 0, "admit-device-not-whitelisted");
        /* 未授权 muse.execute */
        active_binding(&b, 3, 0, "");
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node-1",
                      "alice", "idem-key-1004", "nonce-10004", "req-1000004", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_MUSE_NOT_AUTHORIZED") == 0, "admit-not-authorized");
        /* scope 不足：script.run 需 dangerous scope */
        active_binding(&b, 3, 1, "muse.execute");
        make_envelope(env_buf, sizeof(env_buf), now, "script.run", "{}", 3, "node-1",
                      "alice", "idem-key-1005", "nonce-10005", "req-1000005", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_SCOPE_DENIED") == 0, "admit-scope-denied");
        /* Key 已吊销 */
        active_binding(&b, 3, 1, "muse.execute,muse.execute.dangerous");
        const char *revoked[] = { "key-abc12345" };
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node-1",
                      "alice", "idem-key-1006", "nonce-10006", "req-1000006", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, revoked, 1, err, sizeof(err)) &&
              strcmp(err, "QFR_API_KEY_REVOKED") == 0, "admit-key-revoked");
    }

    /* ---------- r9：admit device_id 归一（裸形／全形双向命中） ----------
     * r8 根因：服务端信封 device_id 回显全形（node//…），本地绑定存裸形，
     * strcmp 原始比较恒不等 → QFR_DEVICE_NOT_WHITELISTED。归一口径与
     * 服务端 bareNodeId 一致：仅去一层 "node//" 前缀。 */
    {
        lea_binding_t b;
        char err[64] = { 0 };
        /* helper 本身：仅去一层前缀；NULL／空／退化 id 归一为空串。 */
        CHECK(strcmp(lea_bare_node_id("node//abc"), "abc") == 0, "r9-bare-strips-one-prefix");
        CHECK(strcmp(lea_bare_node_id("abc"), "abc") == 0, "r9-bare-keeps-bare");
        CHECK(strcmp(lea_bare_node_id(""), "") == 0, "r9-bare-empty");
        CHECK(strcmp(lea_bare_node_id(NULL), "") == 0, "r9-bare-null");
        CHECK(strcmp(lea_bare_node_id("node//"), "") == 0, "r9-bare-degenerate-prefix-only");
        CHECK(strcmp(lea_bare_node_id("node//node//x"), "node//x") == 0,
              "r9-bare-strips-only-one-layer");
        CHECK(lea_device_id_matches("node//node-1", "node-1"), "r9-match-full-vs-bare");
        CHECK(lea_device_id_matches("node-1", "node//node-1"), "r9-match-bare-vs-full");
        CHECK(!lea_device_id_matches("node//node-1", "node-2"), "r9-match-different-device");
        CHECK(!lea_device_id_matches("node//", "node//"), "r9-match-degenerate-never");
        CHECK(!lea_device_id_matches("", ""), "r9-match-empty-never");
        CHECK(!lea_device_id_matches(NULL, "node-1"), "r9-match-null-never");

        /* 四种组合均放行：裸绑定＋全形信封（r8 真实阻塞形态）、
         * 全形绑定＋裸形信封、双裸、双全。 */
        const char *bind_ids[4] = { "node-1", "node//node-1", "node-1", "node//node-1" };
        const char *env_ids[4] = { "node//node-1", "node-1", "node-1", "node//node-1" };
        const char *names[4] = { "r9-admit-bare-bind-full-env", "r9-admit-full-bind-bare-env",
                                 "r9-admit-bare-bare", "r9-admit-full-full" };
        for (int i = 0; i < 4; i++) {
            active_binding(&b, 3, 1, "muse.execute,muse.execute.dangerous");
            snprintf(b.device_id, sizeof(b.device_id), "%s", bind_ids[i]);
            char idem[32], nonce[32], req[32];
            snprintf(idem, sizeof(idem), "idem-key-200%d", i);
            snprintf(nonce, sizeof(nonce), "nonce-2000%d", i);
            snprintf(req, sizeof(req), "req-200000%d", i);
            make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, env_ids[i],
                          "alice", idem, nonce, req, "TEST-UNSIGNED");
            lea_parse_envelope(env_buf, now, &env);
            CHECK(lea_admit(&env, &b, NULL, 0, err, sizeof(err)), names[i]);
        }
        /* 否定：不同设备（全形信封）仍拒绝。 */
        active_binding(&b, 3, 1, "muse.execute,muse.execute.dangerous");
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node//node-2",
                      "alice", "idem-key-2010", "nonce-20100", "req-2010000", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_DEVICE_NOT_WHITELISTED") == 0,
              "r9-admit-full-env-different-device-rejected");
        /* 否定：退化 id（绑定与信封均为 "node//"）永不命中，fail-closed。 */
        active_binding(&b, 3, 1, "muse.execute,muse.execute.dangerous");
        snprintf(b.device_id, sizeof(b.device_id), "node//");
        make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "{}", 3, "node//",
                      "alice", "idem-key-2011", "nonce-20101", "req-2010001", "TEST-UNSIGNED");
        lea_parse_envelope(env_buf, now, &env);
        CHECK(!lea_admit(&env, &b, NULL, 0, err, sizeof(err)) &&
              strcmp(err, "QFR_DEVICE_NOT_WHITELISTED") == 0,
              "r9-admit-degenerate-id-rejected");
    }

    /* ---------- 幂等去重＋持久化 ---------- */
    {
        static lea_idem_t t;
        lea_idem_init(&t);
        lea_idem_entry_t *e = lea_idem_get_or_create(&t, "node-1", "alice", "k-1", 0, now);
        CHECK(e && e->status == LEA_IDEM_RECEIVED, "idem-create-received");
        CHECK(lea_idem_lookup(&t, "node-1", "alice", "k-1") == e, "idem-lookup-hit");
        CHECK(lea_idem_lookup(&t, "node-1", "alice", "k-2") == NULL, "idem-lookup-miss");
        CHECK(lea_idem_lookup(&t, "node-1", "bob", "k-1") == NULL, "idem-key-scoped-by-account");
        lea_idem_set_status(&t, e, LEA_IDEM_RUNNING, NULL, now);
        CHECK(lea_idem_lookup(&t, "node-1", "alice", "k-1")->status == LEA_IDEM_RUNNING,
              "idem-running");
        const char *cached = "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r\"}";
        lea_idem_set_status(&t, e, LEA_IDEM_SUCCEEDED, cached, now);
        CHECK(strcmp(lea_idem_lookup(&t, "node-1", "alice", "k-1")->result, cached) == 0,
              "idem-cached-result");
        /* 带末尾换行的响应存入后须被剥离，JSONL 往返才不断行。 */
        lea_idem_entry_t *e_nl = lea_idem_get_or_create(&t, "node-1", "alice", "k-nl", 0, now);
        char cached_nl[128];
        snprintf(cached_nl, sizeof(cached_nl), "%s\n", cached);
        lea_idem_set_status(&t, e_nl, LEA_IDEM_SUCCEEDED, cached_nl, now);
        CHECK(strchr(lea_idem_lookup(&t, "node-1", "alice", "k-nl")->result, '\n') == NULL,
              "idem-result-newline-stripped");
        /* 持久化往返 */
        static char text[1 << 20];
        CHECK(lea_idem_save_text(&t, text, sizeof(text)), "idem-save-text");
        static lea_idem_t t2;
        CHECK(lea_idem_load_text(&t2, text), "idem-load-text");
        lea_idem_entry_t *e2 = lea_idem_lookup(&t2, "node-1", "alice", "k-1");
        CHECK(e2 && e2->status == LEA_IDEM_SUCCEEDED &&
              strcmp(e2->result, cached) == 0, "idem-roundtrip");
        /* 崩溃残留标 UNKNOWN */
        lea_idem_get_or_create(&t2, "node-1", "alice", "k-9", 0, now);
        CHECK(lea_idem_mark_crashed_unknown(&t2, now) == 1, "idem-crashed-to-unknown");
        CHECK(lea_idem_lookup(&t2, "node-1", "alice", "k-9")->status == LEA_IDEM_UNKNOWN,
              "idem-unknown-status");
        /* 保留期：普通 7 天、危险 30 天 */
        static lea_idem_t t3;
        lea_idem_init(&t3);
        lea_idem_entry_t *old = lea_idem_get_or_create(&t3, "node-1", "alice", "old", 0, now - 8 * 86400);
        lea_idem_set_status(&t3, old, LEA_IDEM_SUCCEEDED, cached, now - 8 * 86400);
        lea_idem_entry_t *old_d = lea_idem_get_or_create(&t3, "node-1", "alice", "old-d", 1, now - 8 * 86400);
        lea_idem_set_status(&t3, old_d, LEA_IDEM_SUCCEEDED, cached, now - 8 * 86400);
        lea_idem_entry_t *fresh = lea_idem_get_or_create(&t3, "node-1", "alice", "fresh", 0, now);
        lea_idem_set_status(&t3, fresh, LEA_IDEM_SUCCEEDED, cached, now);
        CHECK(lea_idem_prune(&t3, now) == 1, "idem-prune-7d-only-normal");
        CHECK(lea_idem_lookup(&t3, "node-1", "alice", "old") == NULL, "idem-pruned-old");
        CHECK(lea_idem_lookup(&t3, "node-1", "alice", "old-d") != NULL, "idem-dangerous-kept-30d");
    }

    /* ---------- FIX1（batch1-fix1）：幂等键绑定请求指纹 ---------- */
    /* 同键不同动作（command／params 任一变）不得回放旧成功结果；
     * 升级前落盘的旧条目无指纹、无法核对时同样拒绝回放（fail-closed）。 */
    {
        static lea_idem_t tf;
        lea_idem_init(&tf);
        char fp_a[65], fp_b[65], fp_c[65], fp_d[65];
        lea_idem_fingerprint(fp_a, "ui.click", "{\"x\":1,\"y\":2}");
        lea_idem_fingerprint(fp_b, "ui.click", "{\"x\":1,\"y\":2}");
        lea_idem_fingerprint(fp_c, "ui.click", "{\"x\":9,\"y\":2}");
        lea_idem_fingerprint(fp_d, "ui.input", "{\"x\":1,\"y\":2}");
        CHECK(strlen(fp_a) == 64 && strcmp(fp_a, fp_b) == 0, "fix1-fp-deterministic");
        CHECK(strcmp(fp_a, fp_c) != 0, "fix1-fp-params-change");
        CHECK(strcmp(fp_a, fp_d) != 0, "fix1-fp-command-change");
        const char *cached_fp = "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r\"}";
        lea_idem_entry_t *fe = lea_idem_get_or_create(&tf, "node-1", "alice", "k-fp", 0, now);
        lea_idem_set_status(&tf, fe, LEA_IDEM_SUCCEEDED, cached_fp, now);
        /* 旧条目无指纹（升级前落盘）＋已有终态缓存 → 拒绝回放。 */
        CHECK(lea_idem_replay_check(fe, fp_a) == 2, "fix1-legacy-no-fp-refuses-replay");
        snprintf(fe->req_fp, sizeof(fe->req_fp), "%s", fp_a);
        CHECK(lea_idem_replay_check(fe, fp_a) == 0, "fix1-fp-match-replays");
        CHECK(lea_idem_replay_check(fe, fp_c) == 1, "fix1-fp-mismatch-refuses-replay");
        CHECK(lea_idem_replay_check(fe, fp_d) == 1, "fix1-fp-command-mismatch-refuses");
        /* 持久化往返保留指纹。 */
        static char ftext[1 << 20];
        CHECK(lea_idem_save_text(&tf, ftext, sizeof(ftext)), "fix1-fp-save-text");
        CHECK(strstr(ftext, fp_a) != NULL, "fix1-fp-persisted");
        static lea_idem_t tf2;
        CHECK(lea_idem_load_text(&tf2, ftext), "fix1-fp-load-text");
        lea_idem_entry_t *fe2 = lea_idem_lookup(&tf2, "node-1", "alice", "k-fp");
        CHECK(fe2 && strcmp(fe2->req_fp, fp_a) == 0, "fix1-fp-roundtrip");
        CHECK(lea_idem_replay_check(fe2, fp_c) == 1, "fix1-fp-roundtrip-still-refuses");
        /* 旧行（无 req_fp 字段）加载后指纹为空 → 同款拒绝回放。 */
        char legacy_line[1024];
        snprintf(legacy_line, sizeof(legacy_line),
                 "{\"device_id\":\"node-1\",\"account_id\":\"alice\",\"key\":\"k-legacy\","
                 "\"status\":\"SUCCEEDED\",\"dangerous\":0,\"created_at\":%lld,"
                 "\"updated_at\":%lld,\"request_id\":\"r\",\"job_id\":\"j\","
                 "\"command\":\"ui.click\",\"result\":{\"ok\":true,\"code\":\"done\",\"request_id\":\"r\"}}",
                 (long long)now, (long long)now);
        static lea_idem_t tf3;
        lea_idem_init(&tf3);
        CHECK(lea_idem_load_line(&tf3, legacy_line), "fix1-legacy-line-loads");
        lea_idem_entry_t *fe3 = lea_idem_lookup(&tf3, "node-1", "alice", "k-legacy");
        CHECK(fe3 && fe3->req_fp[0] == '\0', "fix1-legacy-line-no-fp");
        CHECK(lea_idem_replay_check(fe3, fp_a) == 2, "fix1-legacy-line-refuses-replay");
    }

    /* ---------- 路径规范化与白名单目录判定 ---------- */
    {
        char norm[512];
        CHECK(lea_normalize_path("C:\\Program Files\\QFRemote\\..\\QFRemote\\x.ps1", norm, sizeof(norm)) &&
              strcmp(norm, "C:\\Program Files\\QFRemote\\x.ps1") == 0, "path-normalize-dotdot-inside");
        CHECK(lea_normalize_path("C:\\Program Files\\QFRemote\\..\\..\\Windows\\x.ps1", norm, sizeof(norm)) &&
              strcmp(norm, "C:\\Windows\\x.ps1") == 0, "path-normalize-dotdot-resolves");
        /* 上一级的 .. 只是词法解析到别的目录；真正的安全判定是 under-root。 */
        CHECK(!lea_path_under_root("C:\\Windows\\x.ps1", "C:\\Program Files\\QFRemote"),
              "path-dotdot-outside-install-rejected-by-root-check");
        CHECK(!lea_normalize_path("C:\\..\\x.ps1", norm, sizeof(norm)),
              "path-normalize-dotdot-escape-drive-root");
        CHECK(!lea_normalize_path("..\\evil.ps1", norm, sizeof(norm)), "path-normalize-leading-dotdot");
        CHECK(lea_normalize_path("C:\\ProgramData\\QFR\\LEA\\work\\.\\a.txt", norm, sizeof(norm)) &&
              strcmp(norm, "C:\\ProgramData\\QFR\\LEA\\work\\a.txt") == 0, "path-normalize-dot");
        /* N-01 超长输出边界（double-free 回归）：输出缓冲 260（MAX_PATH）。
         * 旧代码在拼接中途 goto fail 时二次释放已 free 的段（SYSTEM 服务
         * 堆破坏）；以下用例逐一走该路径，ASan 下旧代码必报 heap-double-free。 */
        {
            char norm260[260];
            char big[1200];
            size_t k;
            /* 23 段 × 10 字符＋末段 3 字符：归一化长 2 + 23*11 + 4 = 259，
             * 259 + NUL = 260，恰好装进 260 缓冲 → 成功。 */
            strcpy(big, "C:");
            for (k = 0; k < 23; k++) strcat(big, "\\aaaaaaaaaa");
            strcat(big, "\\aaa");
            CHECK(lea_normalize_path(big, norm260, sizeof(norm260)) &&
                  strlen(norm260) == 259, "path-normalize-259-fits-260");
            /* 末段 4 字符：归一化长 260，260 + NUL = 261 > 260 → 拒绝，
             * 且失败后 out 不留部分输出。 */
            strcpy(big, "C:");
            for (k = 0; k < 23; k++) strcat(big, "\\aaaaaaaaaa");
            strcat(big, "\\aaaa");
            norm260[0] = 'X';
            CHECK(!lea_normalize_path(big, norm260, sizeof(norm260)) &&
                  norm260[0] == '\0', "path-normalize-260-rejected-260");
            /* 1023 字符输入：tmp[1024] 上限内，单段归一化后 1023 字符，
             * 大缓冲成功、260 缓冲拒绝。 */
            memset(big, 'a', 1023);
            big[1023] = '\0';
            {
                char norm2048[2048];
                CHECK(lea_normalize_path(big, norm2048, sizeof(norm2048)) &&
                      strlen(norm2048) == 1023, "path-normalize-1023-input-ok");
            }
            CHECK(!lea_normalize_path(big, norm260, sizeof(norm260)),
                  "path-normalize-1023-input-rejected-260");
            /* 1024 字符输入：超 tmp[1024] 上限，直接拒绝。 */
            memset(big, 'a', 1024);
            big[1024] = '\0';
            CHECK(!lea_normalize_path(big, norm260, sizeof(norm260)),
                  "path-normalize-1024-input-rejected");
            /* 多段路径：128 段 × 1 字符，归一化长 2 + 128*2 = 258 → 成功；
             * 129 段触段数上限 128 → 拒绝（不泄漏）。 */
            strcpy(big, "C:");
            for (k = 0; k < 128; k++) strcat(big, "\\s");
            CHECK(lea_normalize_path(big, norm260, sizeof(norm260)) &&
                  strlen(norm260) == 258, "path-normalize-128-segments-ok");
            strcat(big, "\\s");
            CHECK(!lea_normalize_path(big, norm260, sizeof(norm260)),
                  "path-normalize-129-segments-rejected");
            /* ".." 弹段不泄漏：大量 ".." 来回后仍能正常归一化（ASan 下
             * 无泄漏报告；旧代码每 ".." 漏一次 malloc）。 */
            strcpy(big, "C:\\a\\b\\c\\..\\..\\d\\e\\..\\f.txt");
            CHECK(lea_normalize_path(big, norm260, sizeof(norm260)) &&
                  strcmp(norm260, "C:\\a\\d\\f.txt") == 0,
                  "path-normalize-dotdot-pop-no-leak");
        }
        CHECK(lea_path_under_root("C:\\ProgramData\\QFR\\LEA\\work\\a.txt",
                                  "C:\\ProgramData\\QFR\\LEA\\work"), "path-under-root-ok");
        CHECK(!lea_path_under_root("C:\\ProgramData\\QFR\\LEA\\work2\\a.txt",
                                   "C:\\ProgramData\\QFR\\LEA\\work"), "path-under-root-sibling-prefix");
        CHECK(!lea_path_under_root("C:\\ProgramData\\QFR\\LEA\\work",
                                   "C:\\ProgramData\\QFR\\LEA\\work"), "path-under-root-equal-not-inside");
        CHECK(lea_path_under_root("c:\\programdata\\qfr\\lea\\work\\a.txt",
                                  "C:\\ProgramData\\QFR\\LEA\\work"), "path-under-root-case-insensitive");
    }

    /* ---------- 队列 ---------- */
    {
        static lea_queue_t q;
        lea_queue_init(&q);
        CHECK(lea_queue_total(&q) == 0, "queue-init-empty");
        /* 每项含 8KB params_raw，101 项约 1MB：放静态区，不放栈。 */
        static lea_queue_item_t items[101];
        memset(items, 0, sizeof(items));
        char err[64] = { 0 };
        int enqueued = 0;
        for (int i = 0; i < 100; i++) {
            items[i].dangerous = 0;
            if (lea_queue_enqueue(&q, &items[i], err, sizeof(err))) enqueued++;
        }
        CHECK(enqueued == 100 && lea_queue_total(&q) == 100, "queue-enqueue-100");
        items[100].dangerous = 0;
        CHECK(!lea_queue_enqueue(&q, &items[100], err, sizeof(err)) &&
              strcmp(err, "QFR_QUEUE_FULL") == 0, "queue-full-101st");
        /* FIFO 顺序 */
        lea_queue_item_t *first = lea_queue_dequeue(&q);
        CHECK(first == &items[0], "queue-fifo-order");
        /* 危险 lane 优先 */
        static lea_queue_t q2;
        lea_queue_init(&q2);
        lea_queue_item_t a, b, c;
        memset(&a, 0, sizeof(a));
        memset(&b, 0, sizeof(b));
        memset(&c, 0, sizeof(c));
        a.dangerous = 0; b.dangerous = 1; c.dangerous = 0;
        lea_queue_enqueue(&q2, &a, err, sizeof(err));
        lea_queue_enqueue(&q2, &b, err, sizeof(err));
        lea_queue_enqueue(&q2, &c, err, sizeof(err));
        CHECK(lea_queue_dequeue(&q2) == &b, "queue-dangerous-lane-first");
        CHECK(lea_queue_dequeue(&q2) == &a, "queue-normal-fifo-after-dangerous");
        CHECK(lea_queue_dequeue(&q2) == &c, "queue-normal-second");
        CHECK(lea_queue_dequeue(&q2) == NULL, "queue-drain-empty");
    }

    /* ---------- RC-02：按 Key 摘队列 ---------- */
    {
        static lea_queue_t q3;
        lea_queue_init(&q3);
        static lea_queue_item_t ritems[6];
        memset(ritems, 0, sizeof(ritems));
        char err[64];
        /* 3 条普通（k1,k2,k1）＋2 条危险（k1,k2）＋1 条普通（k2）。 */
        const char *rkeys[6] = { "k_1111111111", "k_2222222222", "k_1111111111",
                                 "k_1111111111", "k_2222222222", "k_2222222222" };
        int rdang[6] = { 0, 0, 0, 1, 1, 0 };
        for (int i = 0; i < 6; i++) {
            snprintf(ritems[i].env.api_key_id, sizeof(ritems[i].env.api_key_id), "%s", rkeys[i]);
            ritems[i].dangerous = rdang[i];
            CHECK(lea_queue_enqueue(&q3, &ritems[i], err, sizeof(err)), "rc02-queue-remove-setup");
        }
        CHECK(lea_queue_total(&q3) == 6, "rc02-queue-remove-total-6");
        int removed = -1;
        lea_queue_item_t *gone = lea_queue_remove_key(&q3, "k_1111111111", &removed);
        CHECK(removed == 3, "rc02-queue-remove-count-3");
        CHECK(gone == &ritems[0] && gone->next == &ritems[2] && gone->next->next == &ritems[3] && gone->next->next->next == NULL,
              "rc02-queue-remove-order-kept");
        CHECK(lea_queue_total(&q3) == 3, "rc02-queue-remove-left-3");
        /* 余下 3 条（全 k2）仍可按原顺序出队 */
        CHECK(lea_queue_dequeue(&q3) == &ritems[4], "rc02-queue-remove-danger-first-left");
        CHECK(lea_queue_dequeue(&q3) == &ritems[1], "rc02-queue-remove-normal-left-1");
        CHECK(lea_queue_dequeue(&q3) == &ritems[5], "rc02-queue-remove-normal-left-2");
        CHECK(lea_queue_dequeue(&q3) == NULL, "rc02-queue-remove-drain-empty");
        /* 空 Key／不存在的 Key／空队列不动 */
        CHECK(lea_queue_remove_key(&q3, "", NULL) == NULL, "rc02-queue-remove-empty-key-null");
        CHECK(lea_queue_remove_key(&q3, "k_9999999999", &removed) == NULL && removed == 0, "rc02-queue-remove-missing-zero");
        CHECK(lea_queue_remove_key(NULL, "k_1111111111", NULL) == NULL, "rc02-queue-remove-null-queue-null");
    }

    /* ---------- H08：内部命令分流只认顶层 "cmd" ---------- */
    {
        char cmd[64] = { 0 };
        CHECK(lea_json_top_level_string("{\"cmd\":\"session.logout\"}", "cmd", cmd, sizeof(cmd)) &&
              strcmp(cmd, "session.logout") == 0, "h08-top-cmd-hit");
        /* params 内嵌套 "cmd" 不得命中（原全文查找会误判进 handle_internal） */
        CHECK(!lea_json_top_level_string(
                  "{\"version\":2,\"command\":\"ui.click\",\"params\":{\"cmd\":\"session.logout\"}}",
                  "cmd", cmd, sizeof(cmd)), "h08-nested-cmd-no-hit");
        CHECK(!lea_json_top_level_string(
                  "{\"request_id\":\"req-1\",\"params\":{\"cmd\":\"session.logout\"}}",
                  "cmd", cmd, sizeof(cmd)), "h08-envelope-nested-cmd-no-hit");
        /* 带空白的顶层 cmd 仍命中 */
        memset(cmd, 0, sizeof(cmd));
        CHECK(lea_json_top_level_string("{ \"cmd\" : \"session.logout\" }", "cmd", cmd, sizeof(cmd)) &&
              strcmp(cmd, "session.logout") == 0, "h08-top-cmd-ws");
        /* 重复顶层 cmd 拒绝（fail-closed） */
        CHECK(!lea_json_top_level_string("{\"cmd\":\"a\",\"cmd\":\"b\"}", "cmd", cmd, sizeof(cmd)),
              "h08-dup-top-cmd-reject");
        /* 顶层 cmd 非字符串拒绝 */
        CHECK(!lea_json_top_level_string("{\"cmd\":123}", "cmd", cmd, sizeof(cmd)),
              "h08-nonstring-cmd-reject");
        /* 转义的顶层 cmd 值正确解码 */
        memset(cmd, 0, sizeof(cmd));
        CHECK(lea_json_top_level_string("{\"cmd\":\"a\\\"b\"}", "cmd", cmd, sizeof(cmd)) &&
              strcmp(cmd, "a\"b") == 0, "h08-top-cmd-escaped");
        /* 顶层 account_id 不被嵌套遮蔽 */
        char acc[128] = { 0 };
        CHECK(lea_json_top_level_string(
                  "{\"x\":{\"account_id\":\"bob\"},\"cmd\":\"session.login_changed\",\"account_id\":\"alice\"}",
                  "account_id", acc, sizeof(acc)) && strcmp(acc, "alice") == 0,
              "h08-top-account-not-shadowed");
    }

    /* ---------- H09：幂等结果截断投毒 ---------- */
    {
        /* 超长结果不得截断成非法 JSON：占位行保留 ok/code/request_id 且合法 */
        static lea_idem_t th;
        lea_idem_init(&th);
        lea_idem_entry_t *e = lea_idem_get_or_create(&th, "node-1", "alice", "k-big", 0, now);
        static char big_resp[20000];
        int bl = snprintf(big_resp, sizeof(big_resp),
                          "{\"ok\":true,\"code\":\"done\",\"request_id\":\"req-big-1\","
                          "\"retryable\":false,\"detail\":\"\",\"result\":{\"output\":\"");
        memset(big_resp + bl, 'x', 12000);
        strcpy(big_resp + bl + 12000, "\"}}");
        lea_idem_set_status(&th, e, LEA_IDEM_SUCCEEDED, big_resp, now);
        CHECK(strstr(e->result, "\"detail\":\"result-truncated\"") != NULL,
              "h09-truncated-placeholder");
        CHECK(strstr(e->result, "\"ok\":true") != NULL, "h09-truncated-keeps-ok");
        CHECK(strstr(e->result, "\"code\":\"done\"") != NULL, "h09-truncated-keeps-code");
        CHECK(strstr(e->result, "\"request_id\":\"req-big-1\"") != NULL,
              "h09-truncated-keeps-request-id");
        CHECK(lea_json_is_valid(e->result), "h09-truncated-placeholder-valid-json");
        /* 占位行可正常 save/load 往返 */
        static char saved_big[65536];
        CHECK(lea_idem_save_text(&th, saved_big, sizeof(saved_big)), "h09-truncated-save");
        static lea_idem_t th_big;
        CHECK(lea_idem_load_text(&th_big, saved_big), "h09-truncated-load");
        lea_idem_entry_t *e_big = lea_idem_lookup(&th_big, "node-1", "alice", "k-big");
        CHECK(e_big && e_big->status == LEA_IDEM_SUCCEEDED &&
              strstr(e_big->result, "result-truncated") != NULL,
              "h09-truncated-roundtrip");
        /* 坏行隔离：坏行跳过，好行保留，不清空整表 */
        static lea_idem_t th2;
        const char *poisoned =
            "{\"device_id\":\"node-1\",\"account_id\":\"alice\",\"key\":\"k-good\",\"status\":\"SUCCEEDED\",\"dangerous\":0,\"created_at\":100,\"updated_at\":100,\"result\":{\"ok\":true}}\n"
            "{\"device_id\":\"node-1\",\"account_id\":\"alice\",\"key\":\"k-bad\",\"status\":\"SUCCEEDED\",\"dangerous\":0,\"created_at\":100,\"updated_at\":100,\"result\":{\"ok\":true,\"output\":\"abc}\n"
            "{\"device_id\":\"node-1\",\"account_id\":\"alice\",\"key\":\"k-good2\",\"status\":\"FAILED\",\"dangerous\":0,\"created_at\":100,\"updated_at\":100,\"result\":null}\n";
        CHECK(lea_idem_load_text(&th2, poisoned), "h09-load-poisoned-ok");
        CHECK(lea_idem_lookup(&th2, "node-1", "alice", "k-good") != NULL,
              "h09-load-keeps-good-before");
        CHECK(lea_idem_lookup(&th2, "node-1", "alice", "k-bad") == NULL,
              "h09-load-skips-bad-line");
        CHECK(lea_idem_lookup(&th2, "node-1", "alice", "k-good2") != NULL,
              "h09-load-keeps-good-after");
        /* save 跳过非法行：手工写一条坏 result 的条目，save 不写毒行 */
        static lea_idem_t th3;
        lea_idem_init(&th3);
        lea_idem_entry_t *eb = lea_idem_get_or_create(&th3, "node-1", "alice", "k-poison", 0, now);
        snprintf(eb->result, sizeof(eb->result), "%s", "{\"ok\":true,\"cut\":");
        eb->status = LEA_IDEM_SUCCEEDED;
        lea_idem_entry_t *eg = lea_idem_get_or_create(&th3, "node-1", "alice", "k-ok", 0, now);
        lea_idem_set_status(&th3, eg, LEA_IDEM_SUCCEEDED, "{\"ok\":true,\"code\":\"done\"}", now);
        static char saved[65536];
        int skipped = -1;
        CHECK(lea_idem_save_text_ex(&th3, saved, sizeof(saved), &skipped), "h09-save-skips-bad");
        CHECK(skipped == 1, "h09-save-skipped-count");
        CHECK(strstr(saved, "k-poison") == NULL, "h09-save-no-poison-line");
        CHECK(strstr(saved, "k-ok") != NULL, "h09-save-keeps-good");
        static lea_idem_t th4;
        CHECK(lea_idem_load_text(&th4, saved), "h09-save-load-roundtrip");
        CHECK(lea_idem_lookup(&th4, "node-1", "alice", "k-ok") != NULL,
              "h09-save-roundtrip-keeps-good");
        CHECK(lea_idem_lookup(&th4, "node-1", "alice", "k-poison") == NULL,
              "h09-save-roundtrip-no-poison");
    }

    /* ---------- H10：队列语义 ---------- */
    {
        char err[64] = { 0 };
        /* 危险 lane 配额：连续 4 条危险后轮转 1 条普通 */
        static lea_queue_t q3;
        lea_queue_init(&q3);
        static lea_queue_item_t d[6], n1;
        memset(d, 0, sizeof(d));
        memset(&n1, 0, sizeof(n1));
        for (int i = 0; i < 6; i++) d[i].dangerous = 1;
        n1.dangerous = 0;
        for (int i = 0; i < 5; i++) lea_queue_enqueue(&q3, &d[i], err, sizeof(err));
        lea_queue_enqueue(&q3, &n1, err, sizeof(err));
        lea_queue_enqueue(&q3, &d[5], err, sizeof(err));
        CHECK(lea_queue_dequeue(&q3) == &d[0], "h10-danger-1");
        CHECK(lea_queue_dequeue(&q3) == &d[1], "h10-danger-2");
        CHECK(lea_queue_dequeue(&q3) == &d[2], "h10-danger-3");
        CHECK(lea_queue_dequeue(&q3) == &d[3], "h10-danger-4");
        CHECK(lea_queue_dequeue(&q3) == &n1, "h10-normal-rotated-after-quota");
        CHECK(lea_queue_dequeue(&q3) == &d[4], "h10-danger-after-rotation");
        CHECK(lea_queue_dequeue(&q3) == &d[5], "h10-danger-last");
        /* 只有危险 lane 时配额不限流 */
        static lea_queue_t q4;
        lea_queue_init(&q4);
        static lea_queue_item_t d2[6];
        memset(d2, 0, sizeof(d2));
        for (int i = 0; i < 6; i++) { d2[i].dangerous = 1; lea_queue_enqueue(&q4, &d2[i], err, sizeof(err)); }
        int got = 0;
        while (lea_queue_dequeue(&q4)) got++;
        CHECK(got == 6, "h10-danger-only-no-starve");
        /* batch seq 单调 */
        static lea_batch_seq_t bs;
        lea_batch_seq_init(&bs);
        long long prev = -99;
        CHECK(lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 1, now, &prev) && prev == -1,
              "h10-seq-first");
        CHECK(lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 2, now, &prev) && prev == 1,
              "h10-seq-incr");
        CHECK(!lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 2, now, NULL),
              "h10-seq-dup-reject");
        CHECK(!lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 1, now, NULL),
              "h10-seq-reorder-reject");
        CHECK(lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 3, now, NULL),
              "h10-seq-resume");
        CHECK(lea_batch_seq_check(&bs, "node-1", "alice", "batch-2", 1, now, NULL),
              "h10-seq-other-batch");
        CHECK(!lea_batch_seq_check(&bs, "node-1", "alice", "batch-2", 1, now, NULL),
              "h10-seq-other-batch-dup");
        CHECK(lea_batch_seq_check(&bs, "node-1", "bob", "batch-1", 1, now, NULL),
              "h10-seq-other-account");
        /* 单条 seq 必须为 1 */
        CHECK(lea_batch_seq_check(&bs, "node-1", "alice", "", 1, now, NULL),
              "h10-single-seq-1");
        CHECK(!lea_batch_seq_check(&bs, "node-1", "alice", "", 2, now, NULL),
              "h10-single-seq-2-reject");
        CHECK(!lea_batch_seq_check(&bs, "node-1", "alice", "batch-1", 0, now, NULL),
              "h10-seq-zero-reject");
        /* DS 复查阻塞项：检查通过、入队失败时回滚，否则重试同 seq 被判重复 */
        static lea_batch_seq_t br;
        lea_batch_seq_init(&br);
        long long p1 = -99, p2 = -99;
        CHECK(lea_batch_seq_check(&br, "node-1", "alice", "batch-r", 1, now, &p1) && p1 == -1,
              "h10-rollback-first-prev");
        CHECK(lea_batch_seq_check(&br, "node-1", "alice", "batch-r", 2, now, &p2) && p2 == 1,
              "h10-rollback-second-prev");
        lea_batch_seq_rollback(&br, "node-1", "alice", "batch-r", 2, p2);
        CHECK(lea_batch_seq_check(&br, "node-1", "alice", "batch-r", 2, now, NULL),
              "h10-rollback-retry-same-seq-accepted");
        CHECK(!lea_batch_seq_check(&br, "node-1", "alice", "batch-r", 2, now, NULL),
              "h10-rollback-retry-then-dup-reject");
        /* 回滚新建 batch 删除条目：重试首步仍按新 batch 接受 */
        static lea_batch_seq_t br2;
        lea_batch_seq_init(&br2);
        long long p3 = -99;
        CHECK(lea_batch_seq_check(&br2, "node-1", "alice", "batch-n", 5, now, &p3) && p3 == -1,
              "h10-rollback-newbatch-prev");
        lea_batch_seq_rollback(&br2, "node-1", "alice", "batch-n", 5, p3);
        CHECK(lea_batch_seq_check(&br2, "node-1", "alice", "batch-n", 5, now, NULL),
              "h10-rollback-newbatch-retry-accepted");
        /* 回滚已被更大 seq 推进时不动（不误删后续记录） */
        lea_batch_seq_check(&br2, "node-1", "alice", "batch-n", 6, now, NULL);
        lea_batch_seq_rollback(&br2, "node-1", "alice", "batch-n", 5, -1);
        CHECK(!lea_batch_seq_check(&br2, "node-1", "alice", "batch-n", 6, now, NULL),
              "h10-rollback-superseded-noop");
        /* 单条无记录，回滚是空操作 */
        lea_batch_seq_rollback(&br2, "node-1", "alice", "", 1, -1);
        CHECK(lea_batch_seq_check(&br2, "node-1", "alice", "", 1, now, NULL),
              "h10-rollback-single-noop");
    }

    /* ---------- 审计脱敏 ---------- */
    {
        char red[64];
        lea_redact_key_prefix("qfr_lea_abcdefgh12345678wxyz", red, sizeof(red));
        CHECK_STR_EQ(red, "qfr_lea_...wxyz", "audit-redact-key-prefix");
        CHECK(strstr(red, "abcdefgh") == NULL, "audit-redact-no-middle");
        lea_audit_event_t ev;
        memset(&ev, 0, sizeof(ev));
        ev.event = "execute";
        ev.trace_id = "trace-1";
        ev.request_id = "req-1";
        ev.account_id = "alice";
        ev.device_id = "node-1";
        ev.api_key_id = "key-abc12345";
        ev.key_prefix_redacted = red;
        ev.binding_epoch = 3;
        ev.command = "script.run";
        ev.params_hash = "deadbeef";
        ev.idempotency_key = "idem-1";
        ev.nonce = "nonce-1";
        ev.result = "ok";
        ev.error_code = "";
        ev.duration_ms = 12;
        char line[8192];
        CHECK(lea_audit_format_line(&ev, "2026-11-10T12:00:00+08:00", line, sizeof(line)),
              "audit-format-line");
        CHECK(strstr(line, "\"command\":\"script.run\"") != NULL, "audit-line-has-command");
        CHECK(strstr(line, "\"params_hash\":\"deadbeef\"") != NULL, "audit-line-has-params-hash");
        CHECK(strstr(line, "abcdefgh") == NULL, "audit-line-no-key-material");
        /* 审计文件追加＋滚动清理 */
        const char *dir = "/tmp/lea-audit-test";
        char cmd[256];
        snprintf(cmd, sizeof(cmd), "rm -rf %s && mkdir -p %s", dir, dir);
        int rc = system(cmd);
        CHECK(rc == 0, "audit-test-dir-setup");
        CHECK(lea_audit_append(dir, "2026-11-10", &ev, "2026-11-10T12:00:00+08:00"),
              "audit-append");
        CHECK(lea_audit_append(dir, "2026-09-01", &ev, "2026-09-01T12:00:00+08:00"),
              "audit-append-old");
        CHECK(lea_audit_prune(dir, 30, "2026-11-10") == 1, "audit-prune-30d");
        CHECK(access("/tmp/lea-audit-test/lea-2026-11-10.jsonl", R_OK) == 0,
              "audit-kept-today");
        CHECK(access("/tmp/lea-audit-test/lea-2026-09-01.jsonl", R_OK) != 0,
              "audit-pruned-old");
    }

    /* ---------- 响应构造 ---------- */
    {
        char resp[512];
        CHECK(lea_build_response(resp, sizeof(resp), 1, "done", "req-1", 0, "",
                                 "{\"exit_code\":0}"), "response-build-ok");
        CHECK(strstr(resp, "\"ok\":true") && strstr(resp, "\"code\":\"done\"") &&
              strstr(resp, "\"request_id\":\"req-1\""), "response-fields");
        CHECK(lea_build_response(resp, sizeof(resp), 0, "QFR_LEA_NOT_BOUND", "req-1", 0,
                                 "", NULL), "response-build-error");
        CHECK(strstr(resp, "\"result\":null") != NULL, "response-null-result");
        /* 超大 result 不得溢出：返回 0 而不是写坏缓冲区。 */
        static char big[70000];
        memset(big, 'x', sizeof(big) - 1);
        big[sizeof(big) - 1] = '\0';
        CHECK(!lea_build_response(resp, sizeof(resp), 1, "done", "req-1", 0, "", big),
              "response-oversize-fails-clean");
        /* JSON 转义 */
        char ebuf[256] = { 0 };
        size_t off = 0;
        CHECK(lea_json_escape_into(ebuf, sizeof(ebuf), &off, "a\"b\\c\nd"), "escape-ok");
        CHECK_STR_EQ(ebuf, "a\\\"b\\\\c\\nd", "escape-content");
    }

    /* ---------- 参数提取 ---------- */
    {
        char args[4][512];
        int n = lea_params_string_array("{\"script\":\"x.ps1\",\"args\":[\"-A\",\"b c\"]}",
                                        "args", args, 4);
        CHECK(n == 2 && strcmp(args[0], "-A") == 0 && strcmp(args[1], "b c") == 0,
              "params-args-array");
        CHECK(lea_params_string_array("{\"script\":\"x.ps1\"}", "args", args, 4) == -1,
              "params-args-missing");
        char script[128];
        CHECK(lea_json_string("{\"script\":\"qf-agent-heal.ps1\"}", "script", script, sizeof(script)) &&
              strcmp(script, "qf-agent-heal.ps1") == 0, "params-script-field");
    }

    /* ---------- 规范串 v2（F-02；与 JS 单测同一向量） ---------- */
    {
        /* 信封向量：与 JS test-lea.js §7b 同一输入／同一期望串。
         * F-02：规范串 20 行（v1 的 19 行＋binding_epoch 之后一行
         * grant_epoch；v 未设 job_id／mode／deadline_ms，缺省 ''／''／0，
         * 故末尾追加 "\n\n\n0"）。 */
        static const char *vec_canonical =
            "qfr-lea-envelope-v2\n2\nreq-0000001\nbatch-0001\n1\nnode-1\nalice\n"
            "key-abc12345\n3\n1\nnonce-00001\n1780000000\n1780000060\nidem-key-0001\n"
            "ui.click\n43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777\n5000\n\n\n0";
        lea_envelope_t v;
        memset(&v, 0, sizeof(v));
        v.version = 2;
        snprintf(v.request_id, sizeof(v.request_id), "req-0000001");
        snprintf(v.batch_id, sizeof(v.batch_id), "batch-0001");
        v.seq = 1;
        snprintf(v.device_id, sizeof(v.device_id), "node-1");
        snprintf(v.account_id, sizeof(v.account_id), "alice");
        snprintf(v.api_key_id, sizeof(v.api_key_id), "key-abc12345");
        v.binding_epoch = 3;
        v.grant_epoch = 1;
        snprintf(v.nonce, sizeof(v.nonce), "nonce-00001");
        v.issued_at = 1780000000;
        v.expires_at = 1780000060;
        snprintf(v.idempotency_key, sizeof(v.idempotency_key), "idem-key-0001");
        snprintf(v.command, sizeof(v.command), "ui.click");
        snprintf(v.params_raw, sizeof(v.params_raw), "{\"a\":1,\"b\":2}");
        v.timeout_ms = 5000;
        v.has_timeout = 1;
        char canon[4096];
        CHECK(lea_envelope_canonical(&v, canon, sizeof(canon)), "canonical-envelope-builds");
        CHECK_STR_EQ(canon, vec_canonical, "canonical-envelope-matches-js-vector");
        /* 经解析路径：线上 params 子串即 stable JSON，原文哈希对上。 */
        {
            char wire[2048];
            snprintf(wire, sizeof(wire),
                     "{\"version\":2,\"request_id\":\"req-0000001\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-00001\",\"issued_at\":1780000000,\"expires_at\":1780000060,"
                     "\"idempotency_key\":\"idem-key-0001\",\"command\":\"ui.click\","
                     "\"params\":{\"a\":1,\"b\":2},\"timeout_ms\":5000,"
                     "\"signature\":\"TEST-UNSIGNED\"}");
            lea_envelope_t pv;
            CHECK(lea_parse_envelope(wire, 1780000000, &pv), "canonical-parse-wire-envelope");
            char canon2[4096];
            CHECK(lea_envelope_canonical(&pv, canon2, sizeof(canon2)) &&
                  strcmp(canon2, vec_canonical) == 0, "canonical-parsed-envelope-matches-vector");
        }
        /* 篡改任一覆盖字段即改变规范串（params／account／timeout／seq／batch／grant_epoch）。 */
        {
            lea_envelope_t m = v;
            snprintf(m.params_raw, sizeof(m.params_raw), "{\"a\":1,\"b\":3}");
            char c2[4096];
            CHECK(lea_envelope_canonical(&m, c2, sizeof(c2)) && strcmp(c2, vec_canonical) != 0,
                  "canonical-changes-on-params-tamper");
            m = v;
            snprintf(m.account_id, sizeof(m.account_id), "mallory");
            CHECK(lea_envelope_canonical(&m, c2, sizeof(c2)) && strcmp(c2, vec_canonical) != 0,
                  "canonical-changes-on-account-tamper");
            m = v;
            m.timeout_ms = 6000;
            CHECK(lea_envelope_canonical(&m, c2, sizeof(c2)) && strcmp(c2, vec_canonical) != 0,
                  "canonical-changes-on-timeout-tamper");
            m = v;
            m.seq = 2;
            CHECK(lea_envelope_canonical(&m, c2, sizeof(c2)) && strcmp(c2, vec_canonical) != 0,
                  "canonical-changes-on-seq-tamper");
            m = v;
            m.grant_epoch = 2;
            CHECK(lea_envelope_canonical(&m, c2, sizeof(c2)) && strcmp(c2, vec_canonical) != 0,
                  "canonical-changes-on-grant-epoch-tamper");
            m = v;
            m.batch_id[0] = '\0';
            char c3[4096];
            CHECK(lea_envelope_canonical(&m, c3, sizeof(c3)) &&
                  strstr(c3, "req-0000001\n\n1\nnode-1") != NULL,
                  "canonical-empty-batch-id-is-empty-line");
        }
        /* 缺 timeout_ms 时取命令默认值（script.run 30000）。 */
        {
            lea_envelope_t d = v;
            snprintf(d.command, sizeof(d.command), "script.run");
            d.has_timeout = 0;
            d.timeout_ms = 0;
            char c4[4096];
            CHECK(lea_envelope_canonical(&d, c4, sizeof(c4)) &&
                  strstr(c4, "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777\n30000") != NULL,
                  "canonical-default-timeout-script-30s");
        }
        /* 非法输入构造失败（fail-closed）。 */
        {
            lea_envelope_t b = v;
            b.version = 1;
            CHECK(!lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-rejects-version-1");
            b = v;
            b.version = 3;
            CHECK(!lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-rejects-version-3");
            b = v;
            b.grant_epoch = -1;
            CHECK(!lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-rejects-grant-epoch-minus-1");
            b = v;
            b.grant_epoch = 9007199254740992LL;
            CHECK(!lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-rejects-grant-epoch-over-2pow53");
            b = v;
            b.grant_epoch = 9007199254740991LL;
            CHECK(lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-accepts-grant-epoch-2pow53-minus-1");
            b = v;
            b.grant_epoch = 0;
            CHECK(lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-accepts-grant-epoch-zero");
            b = v;
            snprintf(b.account_id, sizeof(b.account_id), "a\nb");
            CHECK(!lea_envelope_canonical(&b, canon, sizeof(canon)), "canonical-rejects-newline-in-account");
            CHECK(!lea_envelope_canonical(&v, canon, 64), "canonical-rejects-tiny-buffer");
        }
        /* 票据向量：与 JS test-lea.js §7c 同一输入／同一期望串。 */
        static const char *vec_ticket =
            "qfr-lea-ticket-v1\nalice\nnode-1\n3\n1\n1\nmuse.execute\n"
            "lease-0123456789abcdef\n1780086400";
        char tcanon[1024];
        CHECK(lea_ticket_canonical("alice", "node-1", 3, 1, 1, "muse.execute",
                                   "lease-0123456789abcdef", 1780086400,
                                   tcanon, sizeof(tcanon)),
              "canonical-ticket-builds");
        CHECK_STR_EQ(tcanon, vec_ticket, "canonical-ticket-matches-js-vector");
        CHECK(!lea_ticket_canonical("alice", "node-1", 3, 1, 1,
                                    "muse.execute.dangerous,muse.execute",
                                    "lease-0123456789abcdef", 1780086400,
                                    tcanon, sizeof(tcanon)),
              "canonical-ticket-rejects-unsorted-scopes");
        {
            char t2[1024];
            CHECK(lea_ticket_canonical("alice", "node-1", 3, 1, 0, "muse.execute",
                                       "lease-0123456789abcdef", 1780086400,
                                       t2, sizeof(t2)) && strcmp(t2, vec_ticket) != 0,
                  "canonical-ticket-changes-on-grant-flip");
            CHECK(lea_ticket_canonical("alice", "node-1", 3, 1, 1, "",
                                       "lease-0123456789abcdef", 1780086400,
                                       t2, sizeof(t2)) &&
                  strstr(t2, "1\n\nlease-0123456789abcdef") != NULL,
                  "canonical-ticket-empty-scopes-is-empty-line");
        }
        /* 字段规则。 */
        CHECK(lea_validate_id_field("alice"), "id-field-plain-ok");
        CHECK(lea_validate_id_field("node//test-device-1"), "id-field-slashes-ok");
        CHECK(lea_validate_id_field("al\"ice"), "id-field-quote-allowed-escaped-on-rebuild");
        CHECK(!lea_validate_id_field(""), "id-field-empty-rejected");
        CHECK(!lea_validate_id_field("a\nb"), "id-field-newline-rejected");
        CHECK(!lea_validate_id_field("a\x7f" "b"), "id-field-del-rejected");
        CHECK(lea_validate_scopes_str(""), "scopes-empty-ok");
        CHECK(lea_validate_scopes_str("muse.execute"), "scopes-single-ok");
        CHECK(lea_validate_scopes_str("muse.execute,muse.execute.dangerous"), "scopes-sorted-ok");
        CHECK(!lea_validate_scopes_str("muse.execute.dangerous,muse.execute"), "scopes-unsorted-rejected");
        CHECK(!lea_validate_scopes_str("muse.execute, muse.execute"), "scopes-space-rejected");
        CHECK(!lea_validate_scopes_str("muse.execute,muse.execute"), "scopes-duplicate-rejected");
        CHECK(!lea_validate_scopes_str("muse.execute,"), "scopes-trailing-comma-rejected");
        /* v1：seq 必填且 ≥1；timeout 非法即拒。 */
        {
            char noseq[4096];
            snprintf(noseq, sizeof(noseq),
                     "{\"version\":2,\"request_id\":\"req-0000009\",\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00009\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0009\","
                     "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(noseq, now, &env) &&
                  strcmp(env.error, "QFR_LEA_BAD_ENVELOPE") == 0, "parse-missing-seq-rejected");
            char seq0[4096];
            snprintf(seq0, sizeof(seq0),
                     "{\"version\":2,\"request_id\":\"req-0000010\",\"seq\":0,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00010\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0010\","
                     "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(seq0, now, &env), "parse-seq-zero-rejected");
            char tmo0[4096];
            snprintf(tmo0, sizeof(tmo0),
                     "{\"version\":2,\"request_id\":\"req-0000011\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00011\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0011\","
                     "\"command\":\"sys.info\",\"params\":{},\"timeout_ms\":0,"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(!lea_parse_envelope(tmo0, now, &env), "parse-timeout-zero-rejected");
            /* timeout_ms: null 是显式非法值，不得当缺失回退默认。 */
            snprintf(tmo0, sizeof(tmo0),
                     "{\"version\":2,\"request_id\":\"req-0000011\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00011\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0011\","
                     "\"command\":\"sys.info\",\"params\":{},\"timeout_ms\":null,"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(!lea_parse_envelope(tmo0, now, &env), "parse-timeout-null-rejected");
            /* 嵌套遮蔽：params 含 "timeout_ms":5000 且顶层为 null → 必须拒绝，
             * 不得用全文查找命中嵌套值把顶层 null 洗成 5000。 */
            snprintf(tmo0, sizeof(tmo0),
                     "{\"version\":2,\"request_id\":\"req-0000011\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00011\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0011\","
                     "\"command\":\"sys.info\",\"params\":{\"timeout_ms\":5000},\"timeout_ms\":null,"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(!lea_parse_envelope(tmo0, now, &env), "parse-timeout-nested-shadow-null-rejected");
            /* 顶层胜出：params 嵌套 6000、顶层 5000 → 解析成功且取顶层值 5000。 */
            snprintf(tmo0, sizeof(tmo0),
                     "{\"version\":2,\"request_id\":\"req-0000011\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00011\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0011\","
                     "\"command\":\"sys.info\",\"params\":{\"timeout_ms\":6000},\"timeout_ms\":5000,"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(lea_parse_envelope(tmo0, now, &env) && env.has_timeout && env.timeout_ms == 5000,
                  "parse-timeout-top-level-wins-over-nested");
            /* 嵌套不被采纳：顶层缺失、params 嵌套 5000 → has_timeout 为 0，取命令默认值。 */
            snprintf(tmo0, sizeof(tmo0),
                     "{\"version\":2,\"request_id\":\"req-0000011\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00011\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0011\","
                     "\"command\":\"script.run\",\"params\":{\"timeout_ms\":5000},"
                     "\"signature\":\"TEST-UNSIGNED\"}", now, now + 60);
            CHECK(lea_parse_envelope(tmo0, now, &env) && !env.has_timeout &&
                  lea_effective_timeout_ms(&env) == 30000,
                  "parse-timeout-nested-ignored-when-absent");
            lea_envelope_t s0 = v;
            s0.seq = 0;
            CHECK(!lea_envelope_canonical(&s0, canon, sizeof(canon)), "canonical-rejects-seq-zero");
        }
        /* 票据 grant 严格 0/1；长 scope token（100 字符）两端规则一致。 */
        {
            CHECK(!lea_ticket_canonical("alice", "node-1", 3, 1, 2, "muse.execute",
                                       "lease-0123456789abcdef", 1780086400,
                                       tcanon, sizeof(tcanon)),
                  "canonical-ticket-rejects-grant-2");
            CHECK(!lea_ticket_canonical("alice", "node-1", 3, 1, -1, "muse.execute",
                                       "lease-0123456789abcdef", 1780086400,
                                       tcanon, sizeof(tcanon)),
                  "canonical-ticket-rejects-grant-minus-1");
            char long_scope[128];
            memset(long_scope, 's', 100);
            long_scope[100] = '\0';
            CHECK(lea_validate_scopes_str(long_scope), "scopes-100char-token-ok");
            char t3[1024];
            CHECK(lea_ticket_canonical("alice", "node-1", 3, 1, 1, long_scope,
                                       "lease-0123456789abcdef", 1780086400,
                                       t3, sizeof(t3)) &&
                  strstr(t3, long_scope) != NULL,
                  "canonical-ticket-long-scope-token-ok");
        }
        /* 票据严格解析（lea_parse_ticket，binding.confirm 调用点逻辑）。 */
        {
            lea_ticket_t tk;
            char tj[2048];
            make_ticket(tj, sizeof(tj), NULL, "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk), "parse-ticket-valid");
            CHECK(tk.grant_muse_execute == 1 && strcmp(tk.scopes, "muse.execute") == 0 &&
                  strcmp(tk.lease_id, "lease-0123456789abcdef") == 0 &&
                  tk.expires_at == 1780086400, "parse-ticket-fields");
            /* grant 原值保留：2 可解析，但 canonical 拒绝（调用点不得归一化）。 */
            make_ticket(tj, sizeof(tj), "2", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk) && tk.grant_muse_execute == 2, "parse-ticket-grant-2-kept-raw");
            CHECK(!lea_ticket_canonical(tk.account_id, tk.device_id, tk.binding_epoch, tk.grant_epoch,
                                        (int)tk.grant_muse_execute, tk.scopes, tk.lease_id, tk.expires_at,
                                        tcanon, sizeof(tcanon)),
                  "parse-ticket-grant-2-canonical-rejects");
            make_ticket(tj, sizeof(tj), "-1", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk) && tk.grant_muse_execute == -1, "parse-ticket-grant-minus-1-kept-raw");
            CHECK(!lea_ticket_canonical(tk.account_id, tk.device_id, tk.binding_epoch, tk.grant_epoch,
                                        (int)tk.grant_muse_execute, tk.scopes, tk.lease_id, tk.expires_at,
                                        tcanon, sizeof(tcanon)),
                  "parse-ticket-grant-minus-1-canonical-rejects");
            /* grant 布尔 true → 1（解析层接受）；缺失 → 拒绝。 */
            make_ticket(tj, sizeof(tj), "true", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk) && tk.grant_muse_execute == 1, "parse-ticket-grant-bool-true");
            {
                char no_grant[2048];
                snprintf(no_grant, sizeof(no_grant),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(no_grant, &tk), "parse-ticket-grant-missing-rejected");
            }
            /* scopes 数组／对象 → 拒绝（不得当空串处理，签名不得继续通过）。 */
            make_ticket(tj, sizeof(tj), "1", "[\"muse.execute\"]", "\"lease-0123456789abcdef\"", 0);
            CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-scopes-array-rejected");
            make_ticket(tj, sizeof(tj), "1", "{\"x\":1}", "\"lease-0123456789abcdef\"", 0);
            CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-scopes-object-rejected");
            /* scopes 缺失 → 按空串；未排序 → 拒绝。 */
            make_ticket(tj, sizeof(tj), "1", NULL, "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk) && tk.scopes[0] == '\0', "parse-ticket-scopes-missing-is-empty");
            make_ticket(tj, sizeof(tj), "1", "\"muse.execute.dangerous,muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-scopes-unsorted-rejected");
            /* scopes 257 字节超限 → 拒绝；256 字节通过（v1 上限）。 */
            {
                char long_scopes[300];
                memset(long_scopes, 's', 257);
                long_scopes[257] = '\0';
                char scopes_json[320];
                snprintf(scopes_json, sizeof(scopes_json), "\"%s\"", long_scopes);
                make_ticket(tj, sizeof(tj), "1", scopes_json, "\"lease-0123456789abcdef\"", 0);
                CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-scopes-257-rejected");
                memset(long_scopes, 's', 256);
                long_scopes[256] = '\0';
                snprintf(scopes_json, sizeof(scopes_json), "\"%s\"", long_scopes);
                make_ticket(tj, sizeof(tj), "1", scopes_json, "\"lease-0123456789abcdef\"", 0);
                CHECK(lea_parse_ticket(tj, &tk), "parse-ticket-scopes-256-ok");
            }
            /* lease 200 字符超限 → 拒绝；lease 缺失 → 按空串。 */
            {
                char long_lease[220];
                memset(long_lease, 'a', 200);
                long_lease[200] = '\0';
                char lease_json[240];
                snprintf(lease_json, sizeof(lease_json), "\"%s\"", long_lease);
                make_ticket(tj, sizeof(tj), "1", "\"muse.execute\"", lease_json, 0);
                CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-lease-200-rejected");
                make_ticket(tj, sizeof(tj), "1", "\"muse.execute\"", NULL, 0);
                CHECK(lea_parse_ticket(tj, &tk) && tk.lease_id[0] == '\0', "parse-ticket-lease-missing-is-empty");
            }
            /* 其余必填字段缺失 → 拒绝。 */
            make_ticket(tj, sizeof(tj), "1", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 1);
            CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-expires-missing-rejected");
            {
                char no_sig[2048];
                snprintf(no_sig, sizeof(no_sig),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400}");
                CHECK(!lea_parse_ticket(no_sig, &tk), "parse-ticket-signature-missing-rejected");
            }
            /* 完整 JSON 成员解析：空白变体／重复键／\u 转义／类型与溢出。 */
            {
                /* "scopes"\r:[...]：\r 为合法 JSON 空白，须识别为存在并拒绝。 */
                char ws[2048];
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\"\r:[\"muse.execute\"],"
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(ws, &tk), "parse-ticket-scopes-cr-ws-array-rejected");
                /* "scopes" : "..."（冒号两侧空白）为合法 JSON，须正常解析。 */
                snprintf(ws, sizeof(ws),
                         "{\"account_id\" : \"alice\", \"device_id\" : \"node-1\", \"binding_epoch\" : 3,"
                         "\"grant_epoch\" : 1, \"grant_muse_execute\" : 1, \"scopes\" : \"muse.execute\","
                         "\"lease_id\" : \"lease-0123456789abcdef\", \"expires_at\" : 1780086400,"
                         "\"ticket_signature\" : \"TEST-UNSIGNED\"}");
                CHECK(lea_parse_ticket(ws, &tk) && strcmp(tk.scopes, "muse.execute") == 0,
                      "parse-ticket-ws-around-colon-ok");
                /* 重复 scopes 键 → 拒绝；重复 grant 键 → 拒绝。 */
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"scopes\":\"\",\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(ws, &tk), "parse-ticket-dup-scopes-rejected");
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"grant_muse_execute\":0,"
                         "\"scopes\":\"muse.execute\",\"lease_id\":\"lease-0123456789abcdef\","
                         "\"expires_at\":1780086400,\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(ws, &tk), "parse-ticket-dup-grant-rejected");
                /* \u 转义解码：\u0061lice → alice；代理对 → UTF-8。 */
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"\\u0061lice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(lea_parse_ticket(ws, &tk) && strcmp(tk.account_id, "alice") == 0,
                      "parse-ticket-unicode-escape-ok");
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"\\uD83D\\uDE00alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(lea_parse_ticket(ws, &tk) &&
                      strcmp(tk.account_id, "\xF0\x9F\x98\x80" "alice") == 0,
                      "parse-ticket-surrogate-pair-ok");
                /* grant 1.5（小数）→ 拒绝；binding_epoch 字符串 → 拒绝；尾巴 → 拒绝。 */
                make_ticket(tj, sizeof(tj), "1.5", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
                CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-grant-float-rejected");
                snprintf(ws, sizeof(ws),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":\"3\","
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(ws, &tk), "parse-ticket-epoch-string-rejected");
                make_ticket(tj, sizeof(tj), "1", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
                strncat(tj, " trailing", sizeof(tj) - strlen(tj) - 1);
                CHECK(!lea_parse_ticket(tj, &tk), "parse-ticket-trailing-garbage-rejected");
            }
            /* 转义键与 \u0000：键须解码后比较，解码出的控制字符即拒绝。 */
            {
                char esc[2048];
                /* "sc\u006fpes" 解码后即 scopes，数组值须拒绝（不得当缺失）。 */
                snprintf(esc, sizeof(esc),
                         "{\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"sc\\u006fpes\":[\"muse.execute\"],"
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(esc, &tk), "parse-ticket-escaped-key-scopes-array-rejected");
                /* 键本身用 \u 转义（\u0061ccount_id → account_id）须正常解析。 */
                snprintf(esc, sizeof(esc),
                         "{\"\\u0061ccount_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(lea_parse_ticket(esc, &tk) && strcmp(tk.account_id, "alice") == 0,
                      "parse-ticket-escaped-key-ok");
                /* account 含 \u0000 → 解码即拒绝（不得截断成 alice 通过）。 */
                snprintf(esc, sizeof(esc),
                         "{\"account_id\":\"alice\\u0000evil\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(esc, &tk), "parse-ticket-nul-escape-rejected");
                /* account 含 \n 转义 → 解码出的控制字符即拒绝。 */
                snprintf(esc, sizeof(esc),
                         "{\"account_id\":\"al\\nice\",\"device_id\":\"node-1\",\"binding_epoch\":3,"
                         "\"grant_epoch\":1,\"grant_muse_execute\":1,\"scopes\":\"muse.execute\","
                         "\"lease_id\":\"lease-0123456789abcdef\",\"expires_at\":1780086400,"
                         "\"ticket_signature\":\"TEST-UNSIGNED\"}");
                CHECK(!lea_parse_ticket(esc, &tk), "parse-ticket-newline-escape-rejected");
            }
            /* grant 4294967297：解析保留原值（long long），canonical 拒绝
             *（旧 (int) 窄化会截成 1 而通过）。 */
            make_ticket(tj, sizeof(tj), "4294967297", "\"muse.execute\"", "\"lease-0123456789abcdef\"", 0);
            CHECK(lea_parse_ticket(tj, &tk) && tk.grant_muse_execute == 4294967297LL,
                  "parse-ticket-grant-big-kept-raw");
            CHECK(!lea_ticket_canonical(tk.account_id, tk.device_id, tk.binding_epoch, tk.grant_epoch,
                                        tk.grant_muse_execute, tk.scopes, tk.lease_id, tk.expires_at,
                                        tcanon, sizeof(tcanon)),
                  "parse-ticket-grant-big-canonical-rejects");
        }
        /* seq 全程 64 位：4294967297 不得截成 1；超 long long 即拒绝。 */
        {
            char bigseq[4096];
            snprintf(bigseq, sizeof(bigseq),
                     "{\"version\":2,\"request_id\":\"req-0000012\",\"seq\":4294967297,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00012\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0012\","
                     "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            lea_envelope_t be;
            CHECK(lea_parse_envelope(bigseq, now, &be) && be.seq == 4294967297LL,
                  "parse-seq-4294967297-kept");
            char c5[4096];
            CHECK(lea_envelope_canonical(&be, c5, sizeof(c5)) &&
                  strstr(c5, "\n4294967297\n") != NULL,
                  "canonical-seq-4294967297-not-truncated");
            char ovf[4096];
            snprintf(ovf, sizeof(ovf),
                     "{\"version\":2,\"request_id\":\"req-0000013\",\"seq\":9999999999999999999999,\"device_id\":\"node-1\","
                     "\"account_id\":\"alice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00013\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0013\","
                     "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(ovf, now, &be), "parse-seq-overflow-rejected");
        }
        /* 解析层：含 DEL 的 account_id 拒绝。 */
        {
            char bad[4096];
            snprintf(bad, sizeof(bad),
                     "{\"version\":2,\"request_id\":\"req-0000008\",\"seq\":1,\"device_id\":\"node-1\","
                     "\"account_id\":\"al\x7f" "ice\",\"api_key_id\":\"key-abc12345\","
                     "\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-00008\",\"issued_at\":%lld,"
                     "\"expires_at\":%lld,\"idempotency_key\":\"idem-key-0008\","
                     "\"command\":\"sys.info\",\"params\":{},\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(bad, now, &env), "parse-del-in-account-rejected");
        }
    }

    /* ---------- 信封重建转义（pkg1 #25） ---------- */
    {
        lea_envelope_t e;
        memset(&e, 0, sizeof(e));
        e.version = 2;
        snprintf(e.request_id, sizeof(e.request_id), "req-0000009");
        snprintf(e.batch_id, sizeof(e.batch_id), "batch-0001");
        e.seq = 1;
        snprintf(e.device_id, sizeof(e.device_id), "no\\de-1");
        snprintf(e.account_id, sizeof(e.account_id), "al\"ice");
        snprintf(e.api_key_id, sizeof(e.api_key_id), "key-abc12345");
        e.binding_epoch = 3;
        e.grant_epoch = 1;
        snprintf(e.nonce, sizeof(e.nonce), "nonce-00009");
        e.issued_at = now;
        e.expires_at = now + 60;
        snprintf(e.idempotency_key, sizeof(e.idempotency_key), "idem-key-0009");
        snprintf(e.command, sizeof(e.command), "ui.click");
        snprintf(e.params_raw, sizeof(e.params_raw), "{\"text\":\"a\\\"b\"}");
        e.timeout_ms = 5000;
        e.has_timeout = 1;
        snprintf(e.signature, sizeof(e.signature), "TEST-UNSIGNED");
        char line[8192];
        CHECK(lea_rebuild_envelope(&e, line, sizeof(line)), "rebuild-escapes-builds");
        CHECK(strstr(line, "\"account_id\":\"al\\\"ice\"") != NULL, "rebuild-escapes-quote");
        CHECK(strstr(line, "\"device_id\":\"no\\\\de-1\"") != NULL, "rebuild-escapes-backslash");
        CHECK(strstr(line, "\"params\":{\"text\":\"a\\\"b\"}") != NULL, "rebuild-params-verbatim");
        /* F-02：重建行含 version 2 与 grant_epoch。 */
        CHECK(strstr(line, "\"version\":2") != NULL, "rebuild-has-version-2");
        CHECK(strstr(line, "\"grant_epoch\":1") != NULL, "rebuild-has-grant-epoch");
        /* 重建行可再解析，且字段原样回来（无注入、无断裂）。 */
        lea_envelope_t back;
        CHECK(lea_parse_envelope(line, now, &back), "rebuild-line-reparses");
        CHECK(back.version == 2 && back.grant_epoch == 1, "rebuild-version-grant-epoch-roundtrip");
        CHECK(strcmp(back.account_id, "al\"ice") == 0 &&
              strcmp(back.device_id, "no\\de-1") == 0, "rebuild-fields-roundtrip");
        CHECK(strcmp(back.params_raw, "{\"text\":\"a\\\"b\"}") == 0, "rebuild-params-roundtrip");
        /* 注入形态：account 含 "command" 片段时，转义后的引号破坏了
         * "command":" 的字面形态，解析出的 command 仍是原命令，不被改写。 */
        snprintf(e.account_id, sizeof(e.account_id), "x\",\"command\":\"script.run");
        CHECK(lea_rebuild_envelope(&e, line, sizeof(line)), "rebuild-injection-shape-builds");
        CHECK(lea_parse_envelope(line, now, &back) &&
              strcmp(back.command, "ui.click") == 0 &&
              strcmp(back.account_id, "x\",\"command\":\"script.run") == 0,
              "rebuild-injection-shape-contained");
        /* 全部字符串字段转义（#25 全覆盖）：request_id／nonce／idempotency_key
         * 含引号时输出为转义形态（不做解析回绕——其须合 token 规则）。 */
        {
            lea_envelope_t f;
            memset(&f, 0, sizeof(f));
            f.version = 2;
            snprintf(f.request_id, sizeof(f.request_id), "req-\"000010\"");
            f.seq = 1;
            snprintf(f.device_id, sizeof(f.device_id), "node-1");
            snprintf(f.account_id, sizeof(f.account_id), "alice");
            snprintf(f.api_key_id, sizeof(f.api_key_id), "key-abc12345");
            f.binding_epoch = 3;
            f.grant_epoch = 1;
            snprintf(f.nonce, sizeof(f.nonce), "non\"ce-00010");
            f.issued_at = now;
            f.expires_at = now + 60;
            snprintf(f.idempotency_key, sizeof(f.idempotency_key), "idem-\"key-0010\"");
            snprintf(f.command, sizeof(f.command), "ui.click");
            snprintf(f.params_raw, sizeof(f.params_raw), "{}");
            f.timeout_ms = 5000;
            f.has_timeout = 1;
            char line2[8192];
            CHECK(lea_rebuild_envelope(&f, line2, sizeof(line2)), "rebuild-token-fields-escaped-builds");
            CHECK(strstr(line2, "\"request_id\":\"req-\\\"000010\\\"\"") != NULL, "rebuild-escapes-request-id");
            CHECK(strstr(line2, "\"nonce\":\"non\\\"ce-00010\"") != NULL, "rebuild-escapes-nonce");
            CHECK(strstr(line2, "\"idempotency_key\":\"idem-\\\"key-0010\\\"\"") != NULL, "rebuild-escapes-idempotency-key");
        }
        /* batch／device／account／api_key／signature 含引号与反斜杠时重建后
         * 解析回原值（往返原样）。 */
        {
            lea_envelope_t f2;
            memset(&f2, 0, sizeof(f2));
            f2.version = 2;
            snprintf(f2.request_id, sizeof(f2.request_id), "req-0000010");
            snprintf(f2.batch_id, sizeof(f2.batch_id), "ba\"tch\\-0001");
            f2.seq = 1;
            snprintf(f2.device_id, sizeof(f2.device_id), "no\"de\\-1");
            snprintf(f2.account_id, sizeof(f2.account_id), "al\"ice\\x");
            snprintf(f2.api_key_id, sizeof(f2.api_key_id), "key-\"abc");
            f2.binding_epoch = 3;
            f2.grant_epoch = 1;
            snprintf(f2.nonce, sizeof(f2.nonce), "nonce-00010");
            f2.issued_at = now;
            f2.expires_at = now + 60;
            snprintf(f2.idempotency_key, sizeof(f2.idempotency_key), "idem-key-0010");
            snprintf(f2.command, sizeof(f2.command), "ui.click");
            snprintf(f2.params_raw, sizeof(f2.params_raw), "{}");
            f2.timeout_ms = 5000;
            f2.has_timeout = 1;
            snprintf(f2.signature, sizeof(f2.signature), "SIG\"N");
            char line3[8192];
            CHECK(lea_rebuild_envelope(&f2, line3, sizeof(line3)), "rebuild-id-fields-escaped-builds");
            CHECK(strstr(line3, "\"signature\":\"SIG\\\"N\"") != NULL, "rebuild-escapes-signature");
            lea_envelope_t back2;
            CHECK(lea_parse_envelope(line3, now, &back2), "rebuild-id-fields-reparses");
            CHECK(strcmp(back2.batch_id, "ba\"tch\\-0001") == 0 &&
                  strcmp(back2.device_id, "no\"de\\-1") == 0 &&
                  strcmp(back2.account_id, "al\"ice\\x") == 0 &&
                  strcmp(back2.api_key_id, "key-\"abc") == 0 &&
                  strcmp(back2.signature, "SIG\"N") == 0,
                  "rebuild-id-fields-roundtrip");
        }
        /* params_raw 非法即拒（不输出非法 JSON）。 */
        {
            lea_envelope_t g = e;
            snprintf(g.params_raw, sizeof(g.params_raw), "not-json");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-non-json-params");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":1} trailing");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-trailing-params");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":\"unterminated}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-unterminated-params");
            /* 严格 JSON 对象校验：只做花括号配平不算校验，下列非法原文须拒。 */
            snprintf(g.params_raw, sizeof(g.params_raw), "{a:1}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-unquoted-key");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":1,}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-trailing-comma");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":01}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-leading-zero");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":\"x\\q\"}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-bad-escape");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":1e}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-bad-exponent");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":\"\\u12\"}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-short-unicode-escape");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":tru}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-bad-literal");
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":1} {\"b\":2}");
            CHECK(!lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-rejects-second-object");
            /* 合法嵌套（对象／数组／转义／unicode／指数）须通过。 */
            snprintf(g.params_raw, sizeof(g.params_raw), "{\"a\":[1,{\"b\":null}],\"c\":true,\"d\":\"\\u0041\\n\",\"e\":1.5e-3}");
            CHECK(lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-accepts-strict-nested-json");
            snprintf(g.params_raw, sizeof(g.params_raw), "{ }");
            CHECK(lea_rebuild_envelope(&g, line, sizeof(line)), "rebuild-accepts-empty-object-ws");
        }
        /* 缓冲不足返回 0，不输出截断 JSON。 */
        char tiny[64];
        CHECK(!lea_rebuild_envelope(&e, tiny, sizeof(tiny)), "rebuild-tiny-buffer-fails-clean");
    }

    /* ---------- #22 params：缺失为空对象、长参数保留、超长／非法明确拒绝 ---------- */
    {
        char *big = (char *)malloc(70000);
        CHECK(big != NULL, "m22-alloc");
        if (big) {
            /* 缺失 params → {}。 */
            {
                char env2[2048];
                snprintf(env2, sizeof(env2),
                    "{\"version\":2,\"request_id\":\"req-m22a01\",\"batch_id\":\"batch-0001\","
                    "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                    "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-m22a01\","
                    "\"issued_at\":%lld,\"expires_at\":%lld,\"idempotency_key\":\"idem-m22a01\","
                    "\"command\":\"sys.info\",\"timeout_ms\":5000,\"signature\":\"TEST-UNSIGNED\"}",
                    now, now + 60);
                lea_envelope_t e2;
                CHECK(lea_parse_envelope(env2, now, &e2) && strcmp(e2.params_raw, "{}") == 0,
                      "m22-params-missing-is-empty-object");
            }
            /* 约 20KB 合法 params（> 旧 8192 上限）须完整保留。 */
            {
                char pad[20000];
                memset(pad, 'a', sizeof(pad) - 1);
                pad[sizeof(pad) - 1] = '\0';
                int n = snprintf(big, 70000,
                    "{\"version\":2,\"request_id\":\"req-m22b01\",\"batch_id\":\"batch-0001\","
                    "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                    "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-m22b01\","
                    "\"issued_at\":%lld,\"expires_at\":%lld,\"idempotency_key\":\"idem-m22b01\","
                    "\"command\":\"sys.info\",\"params\":{\"pad\":\"%s\"},"
                    "\"timeout_ms\":5000,\"signature\":\"TEST-UNSIGNED\"}",
                    now, now + 60, pad);
                CHECK(n > 0 && n < 70000, "m22-big-built");
                lea_envelope_t e2;
                CHECK(lea_parse_envelope(big, now, &e2) && strlen(e2.params_raw) > 8192,
                      "m22-params-20k-preserved");
            }
            /* 约 40KB params（> 32768 上限）须明确拒绝，不得静默置 {}。 */
            {
                char pad[40000];
                memset(pad, 'b', sizeof(pad) - 1);
                pad[sizeof(pad) - 1] = '\0';
                int n = snprintf(big, 70000,
                    "{\"version\":2,\"request_id\":\"req-m22c01\",\"batch_id\":\"batch-0001\","
                    "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                    "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,\"nonce\":\"nonce-m22c01\","
                    "\"issued_at\":%lld,\"expires_at\":%lld,\"idempotency_key\":\"idem-m22c01\","
                    "\"command\":\"sys.info\",\"params\":{\"pad\":\"%s\"},"
                    "\"timeout_ms\":5000,\"signature\":\"TEST-UNSIGNED\"}",
                    now, now + 60, pad);
                CHECK(n > 0 && n < 70000, "m22-oversize-built");
                lea_envelope_t e2;
                CHECK(!lea_parse_envelope(big, now, &e2) &&
                      strcmp(e2.error, LEA_ERR_BAD_ENVELOPE) == 0 &&
                      strcmp(e2.error_detail, "params-oversize-or-invalid") == 0,
                      "m22-params-40k-rejected");
            }
            /* params 非对象（字符串／数组）须拒绝。 */
            {
                lea_envelope_t e2;
                make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "\"x\"",
                              3, "node-1", "alice", "idem-m22d01", "nonce-m22d01",
                              "req-m22d01", "TEST-UNSIGNED");
                CHECK(!lea_parse_envelope(env_buf, now, &e2), "m22-params-string-rejected");
                make_envelope(env_buf, sizeof(env_buf), now, "sys.info", "[1,2]",
                              3, "node-1", "alice", "idem-m22d02", "nonce-m22d02",
                              "req-m22d02", "TEST-UNSIGNED");
                CHECK(!lea_parse_envelope(env_buf, now, &e2), "m22-params-array-rejected");
            }
        }
        free(big);
    }

    /* ---------- #17 吊销写入方＋顶层字符串数组 ---------- */
    {
        char ids[8][128];
        int n = lea_json_top_level_string_array(
            "{\"cmd\":\"keys.sync-revoked\",\"key_ids\":[\"k_abc1234567\",\"k_xyz1234567\"]}",
            "key_ids", ids, 8);
        CHECK(n == 2 && strcmp(ids[0], "k_abc1234567") == 0 && strcmp(ids[1], "k_xyz1234567") == 0,
              "m17-top-array");
        CHECK(lea_json_top_level_string_array(
            "{\"cmd\":\"keys.sync-revoked\",\"key_ids\":[]}", "key_ids", ids, 8) == 0,
            "m17-top-array-empty");
        CHECK(lea_json_top_level_string_array(
            "{\"cmd\":\"keys.sync-revoked\"}", "key_ids", ids, 8) == -1,
            "m17-top-array-missing");
        CHECK(lea_json_top_level_string_array(
            "{\"cmd\":\"keys.sync-revoked\",\"key_ids\":\"k_abc1234567\"}", "key_ids", ids, 8) == -1,
            "m17-top-array-not-array");
        CHECK(lea_json_top_level_string_array(
            "{\"cmd\":\"keys.sync-revoked\",\"key_ids\":[\"k_abc1234567\",123]}", "key_ids", ids, 8) == -1,
            "m17-top-array-nonstring-elem");
        /* 嵌套在 params 里的同名键不得命中顶层。 */
        CHECK(lea_json_top_level_string_array(
            "{\"cmd\":\"x\",\"params\":{\"key_ids\":[\"k_abc1234567\"]}}", "key_ids", ids, 8) == -1,
            "m17-top-array-nested-not-matched");
        /* 转义元素解码。 */
        n = lea_json_top_level_string_array(
            "{\"key_ids\":[\"k_a\\\"b\"]}", "key_ids", ids, 8);
        CHECK(n == 1 && strcmp(ids[0], "k_a\"b") == 0, "m17-top-array-escaped");
        /* lea_revoked_write：排序＋去重＋全量替换；非法 id 整单拒绝。 */
        const char *path = "/tmp/m17-revoked.txt";
        remove(path);
        const char *set1[] = { "k_bbb2222222", "k_aaa1111111", "k_bbb2222222" };
        CHECK(lea_revoked_write(path, set1, 3), "m17-revoked-write");
        {
            FILE *f = fopen(path, "r");
            CHECK(f != NULL, "m17-revoked-readable");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\n") == 0, "m17-revoked-sorted-dedup");
        }
        const char *bad[] = { "k_aaa1111111", "bad id!" };
        CHECK(!lea_revoked_write(path, bad, 2), "m17-revoked-bad-id-rejected");
        {
            /* 拒绝后文件内容不变（无残集）。 */
            FILE *f = fopen(path, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\n") == 0, "m17-revoked-reject-keeps-file");
        }
        CHECK(lea_revoked_write(path, NULL, 0), "m17-revoked-clear");
        {
            FILE *f = fopen(path, "r");
            int c = f ? fgetc(f) : -2;
            if (f) fclose(f);
            CHECK(c == EOF, "m17-revoked-empty-after-clear");
        }
        remove(path);
    }

    /* ---------- #17 第二轮：lea_revoked_merge 并集合并 ----------
     * keys.sync-revoked 有两个全量替换写入方（H21 推送与 rebind 快照），
     * 到达顺序无保证；合并写入使陈旧快照／空集至多无操作、永不缩表。
     * lea_revoked_write 全量替换语义本身不动（上块用例仍覆盖）。 */
    {
        const char *mpath = "/tmp/m17-revoked-merge.txt";
        remove(mpath);
        const char *mset1[] = { "k_bbb2222222", "k_aaa1111111", "k_bbb2222222" };
        CHECK(lea_revoked_merge(mpath, mset1, 3), "m17-merge-missing-file");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\n") == 0, "m17-merge-sorted-dedup");
        }
        const char *mset2[] = { "k_ccc3333333" };
        CHECK(lea_revoked_merge(mpath, mset2, 1), "m17-merge-adds");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-union");
        }
        /* 陈旧快照（缺 k_bbb/k_ccc）不得缩表。 */
        const char *mstale[] = { "k_aaa1111111" };
        CHECK(lea_revoked_merge(mpath, mstale, 1), "m17-merge-stale-ok");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-stale-no-shrink");
        }
        /* 空集即无操作。 */
        CHECK(lea_revoked_merge(mpath, NULL, 0), "m17-merge-empty-ok");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-empty-noop");
        }
        /* 传入非法 id 整单拒绝、文件不变。 */
        const char *mbad[] = { "k_ddd4444444", "bad id!" };
        CHECK(!lea_revoked_merge(mpath, mbad, 2), "m17-merge-bad-id-rejected");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-reject-keeps-file");
        }
        /* 空集真 no-op：缺失文件也不创建。 */
        remove(mpath);
        CHECK(lea_revoked_merge(mpath, NULL, 0) && access(mpath, F_OK) != 0, "m17-merge-empty-missing-noop");
        /* 路径是目录即整单拒绝（读盘失败非 ENOENT）。 */
        CHECK(!lea_revoked_merge("/tmp", mset2, 1), "m17-merge-dir-rejected");
        /* 末行无换行照常读。 */
        {
            FILE *f = fopen(mpath, "w");
            if (f) { fputs("k_aaa1111111\nk_bbb2222222", f); fclose(f); }
        }
        CHECK(lea_revoked_merge(mpath, mset2, 1), "m17-merge-no-trailing-newline-ok");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-no-trailing-newline-union");
        }
        /* 600 行重复行：去重后不超上限，合并成功。 */
        {
            FILE *f = fopen(mpath, "w");
            if (f) { for (int i = 0; i < 600; i++) fputs("k_aaa1111111\n", f); fclose(f); }
        }
        CHECK(lea_revoked_merge(mpath, mset2, 1), "m17-merge-dup-lines-ok");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_ccc3333333\n") == 0, "m17-merge-dup-lines-dedup");
        }
        /* 传入 key_ids 为 NULL 但 n>0 即拒绝（禁解引用 NULL）。 */
        CHECK(!lea_revoked_merge(mpath, NULL, 1), "m17-merge-null-ids-rejected");
        /* 行尾 tab／大量空格：整行读＋先 trim 再校验，不误拒。 */
        {
            FILE *f = fopen(mpath, "w");
            if (f) { fputs("k_aaa1111111\t\nk_bbb2222222", f); for (int i = 0; i < 2000; i++) fputc(' ', f); fputc('\n', f); fclose(f); }
        }
        CHECK(lea_revoked_merge(mpath, mset2, 1), "m17-merge-trailing-ws-ok");
        {
            FILE *f = fopen(mpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "m17-merge-trailing-ws-union");
        }
        /* 上限边界（自证式）：511 个唯一 id＋1 个新 id＝512，合并成功；
         * 再加 1 个即 513，去重后超上限整单拒绝、文件不变（512 行）。
         * 先证 511 行可读，再证超限拒绝，拒绝原因不可能是“行非法”。 */
        {
            FILE *f = fopen(mpath, "w");
            if (f) {
                for (int i = 0; i < 511; i++) fprintf(f, "k_%08d\n", i);
                fclose(f);
            }
        }
        const char *mcap1[] = { "k_bbb2222222" };
        CHECK(lea_revoked_merge(mpath, mcap1, 1), "m17-merge-cap-512-ok");
        {
            FILE *f = fopen(mpath, "r");
            int lines = 0;
            char lb[256];
            while (f && fgets(lb, sizeof(lb), f)) lines++;
            if (f) fclose(f);
            CHECK(lines == 512, "m17-merge-cap-512-lines");
        }
        CHECK(!lea_revoked_merge(mpath, mset2, 1), "m17-merge-over-cap-rejected");
        {
            FILE *f = fopen(mpath, "r");
            int lines = 0;
            char lb[256];
            while (f && fgets(lb, sizeof(lb), f)) lines++;
            if (f) fclose(f);
            CHECK(lines == 512, "m17-merge-over-cap-keeps-file");
        }
        remove(mpath);
    }

    /* ---------- #17 R6：写前 CAS——H21 直写落在读-写之间不得丢项 ----------
     * 钩子在 merge 基线读后、写前重读前把文件全量替换为 [A,D]（H21 直写
     * 形态）。无 CAS 时 merge 会以 [A,B,C] 覆盖丢 D，且只验传入 id 的
     * 写后校验照常通过；有 CAS 时应检测到文件已变、重合并，最终表含 D。
     * 仅在定义 LEA_TEST_HOOKS 时跑（钩子本身只在该宏下编译）。 */
#ifdef LEA_TEST_HOOKS
    {
        const char *cpath = "/tmp/m17-revoked-cas.txt";
        remove(cpath);
        const char *cinit[] = { "k_aaa1111111", "k_bbb2222222" };
        CHECK(lea_revoked_write(cpath, cinit, 2), "m17-cas-setup");
        g_cas_hook_fired = 0;
        lea_revoked_merge_set_pre_write_hook(cas_hook);
        const char *cinc[] = { "k_ccc3333333" };
        CHECK(lea_revoked_merge(cpath, cinc, 1), "m17-cas-merge-ok");
        lea_revoked_merge_set_pre_write_hook(NULL);
        {
            FILE *f = fopen(cpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\nk_ddd4444444\n") == 0, "m17-cas-keeps-h21-item");
        }
        remove(cpath);
    }

    /* ---------- #1 版本化：世代合并——陈旧 H21 落在写盘与世代推进之间 ----------
     * 钩子第 2 次调用（世代推进后、最终重读前）把文件全量替换为 [A]
     * （陈旧 H21 形态，丢 B、C）。无最终重读＋重试时 merge 返回成功但
     * 表只剩 [A]；有最终重读时应发现期望集缺失、以外层累积期望集重合并，
     * 最终表为 [A,B,C] 且世代文件为 6。 */
    {
        const char *gpath = "/tmp/m17-revoked-gen.txt";
        char genfile[512];
        CHECK(lea_revoked_gen_path(gpath, genfile, sizeof(genfile)), "gen-merge-genpath-ok");
        CHECK(strcmp(genfile, "/tmp/m17-revoked-gen.gen") == 0, "gen-merge-genpath-txt-suffix");
        remove(gpath);
        remove(genfile);
        const char *ginit[] = { "k_aaa1111111", "k_bbb2222222" };
        CHECK(lea_revoked_write(gpath, ginit, 2), "gen-merge-setup");
        CHECK(lea_revoked_generation_write(genfile, 5), "gen-merge-setup-gen");
        g_gen_hook_calls = 0;
        lea_revoked_merge_set_pre_write_hook(gen_hook);
        const char *ginc[] = { "k_ccc3333333" };
        int gstale = -1;
        CHECK(lea_revoked_merge_with_generation(gpath, ginc, 1, 6, &gstale), "gen-merge-ok");
        CHECK(gstale == 0, "gen-merge-not-stale");
        lea_revoked_merge_set_pre_write_hook(NULL);
        {
            FILE *f = fopen(gpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen-merge-final-table");
        }
        {
            long long gv = -1;
            CHECK(lea_revoked_generation_read(genfile, &gv) && gv == 6, "gen-merge-final-gen");
        }
        remove(gpath);
        remove(genfile);
    }

    /* ---------- #1 版本化 R2：入口一次性 stale 检查＋世代稳定性重验 ----------
     * 三个模式共用同一初态（表 [A,B]、世代 5，传入 [C]、generation 6）：
     * 模式 3＝R2-2.1 反例（世代推进后更新推送世代 9 已到、表又被陈旧
     * 推送覆盖为 [A]）：旧写法第 2 轮入口 `6 < 9` 即判 stale 返回 0，
     * 表停在 [A]；新写法只在首轮判 stale，重试轮以累积期望集重合并，
     * 终表 [A,B,C]、世代保持 9（不回退）。模式 1＝R2-2.2 稳定性·更新
     * （世代被推到 9、表未变）：须多跑一轮确认稳定后才返回 1。模式 2
     * ＝R2-2.2 稳定性·回退（世代被回退到 2）：须重合并一轮重断世代，
     * 终表 [A,B,C]、世代恢复为 6。 */
    {
        const char *gpath = "/tmp/m17-revoked-gen2.txt";
        char genfile[512];
        CHECK(lea_revoked_gen_path(gpath, genfile, sizeof(genfile)), "gen2-genpath-ok");
        const char *ginit[] = { "k_aaa1111111", "k_bbb2222222" };
        const char *ginc[] = { "k_ccc3333333" };
        /* 模式 3：2.1 反例。 */
        remove(gpath);
        remove(genfile);
        CHECK(lea_revoked_write(gpath, ginit, 2), "gen2-setup");
        CHECK(lea_revoked_generation_write(genfile, 5), "gen2-setup-gen");
        g_gen_interleave_mode = 3;
        g_gen_hook_calls = 0;
        lea_revoked_merge_set_pre_write_hook(gen_interleave_hook);
        int gstale = -1;
        CHECK(lea_revoked_merge_with_generation(gpath, ginc, 1, 6, &gstale), "gen2-retry-not-stale-ok");
        CHECK(gstale == 0, "gen2-retry-not-stale-flag");
        lea_revoked_merge_set_pre_write_hook(NULL);
        {
            FILE *f = fopen(gpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen2-retry-final-table");
        }
        {
            long long gv = -1;
            CHECK(lea_revoked_generation_read(genfile, &gv) && gv == 9, "gen2-retry-final-gen-kept");
        }
        /* 模式 1：2.2 稳定性·更新。定位说明：本测试锁定新写法在世代被
         * 推高时不误报失败／不回退（回归防护），旧写法下也通过，非旧
         * bug 反例——与模式 2／模式 3（旧写法失败型）定位不同。 */
        remove(gpath);
        remove(genfile);
        CHECK(lea_revoked_write(gpath, ginit, 2), "gen2-stable-setup");
        CHECK(lea_revoked_generation_write(genfile, 5), "gen2-stable-setup-gen");
        g_gen_interleave_mode = 1;
        g_gen_hook_calls = 0;
        lea_revoked_merge_set_pre_write_hook(gen_interleave_hook);
        CHECK(lea_revoked_merge_with_generation(gpath, ginc, 1, 6, NULL), "gen2-stable-newer-ok");
        lea_revoked_merge_set_pre_write_hook(NULL);
        {
            FILE *f = fopen(gpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen2-stable-newer-table");
        }
        {
            long long gv = -1;
            CHECK(lea_revoked_generation_read(genfile, &gv) && gv == 9, "gen2-stable-newer-gen");
        }
        /* 模式 2：2.2 稳定性·回退。 */
        remove(gpath);
        remove(genfile);
        CHECK(lea_revoked_write(gpath, ginit, 2), "gen2-regress-setup");
        CHECK(lea_revoked_generation_write(genfile, 5), "gen2-regress-setup-gen");
        g_gen_interleave_mode = 2;
        g_gen_hook_calls = 0;
        lea_revoked_merge_set_pre_write_hook(gen_interleave_hook);
        CHECK(lea_revoked_merge_with_generation(gpath, ginc, 1, 6, NULL), "gen2-stable-regress-ok");
        lea_revoked_merge_set_pre_write_hook(NULL);
        {
            FILE *f = fopen(gpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen2-stable-regress-table");
        }
        {
            long long gv = -1;
            CHECK(lea_revoked_generation_read(genfile, &gv) && gv == 6, "gen2-stable-regress-gen-restored");
        }
        remove(gpath);
        remove(genfile);
    }
#endif

    /* ---------- F-01：吊销表三态 fail-closed（GPT 第二轮审计 F-01） ----------
     * 旧 key_is_revoked：fopen 失败即当“未吊销”。新 lea_revoked_check 三态
     * （REVOKED / NOT_REVOKED / ERROR），快照严格校验全有或全无。
     * 调用点（QFRLEA.c 两处）的三态映射由 lea_revocation_error_code 集中
     * 承担并在此覆盖全部臂；QFRLEA.c 本体只做 mingw 交叉编译检查
     * （Linux 沙箱跑不了 Windows 服务），真机故障注入见回报未完成项。 */
    {
        const char *fpath = "/tmp/f01-revoked.txt";
        char gpath[512];
        CHECK(lea_revoked_gen_path(fpath, gpath, sizeof(gpath)), "f01-genpath-ok");
        long long snap = -2;
        /* 合法命中／未命中／快照世代回填。 */
        remove(fpath);
        remove(gpath);
        CHECK(f01_write_text(fpath, "k_aaa1111111\nk_bbb2222222\n"), "f01-legal-setup");
        CHECK(lea_revoked_generation_write(gpath, 3), "f01-legal-setup-gen");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, &snap) == LEA_REVOCATION_REVOKED, "f01-legal-hit");
        CHECK(snap == 3, "f01-legal-hit-snap-gen");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 3, 1, NULL) == LEA_REVOCATION_NOT_REVOKED, "f01-legal-miss");
        CHECK(lea_revoked_validate_snapshot(fpath, 3, 1, &snap) && snap == 3, "f01-legal-validate-ok");
        /* 合法空表（带世代标记）。 */
        remove(fpath);
        remove(gpath);
        CHECK(f01_write_text(fpath, ""), "f01-empty-setup");
        CHECK(lea_revoked_generation_write(gpath, 3), "f01-empty-setup-gen");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 3, 1, NULL) == LEA_REVOCATION_NOT_REVOKED, "f01-legal-empty-with-gen");
        /* 裸空文件（无世代标记）→ ERROR。 */
        remove(gpath);
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 0, 0, NULL) == LEA_REVOCATION_ERROR, "f01-bare-empty-error");
        /* 空文件＋世代陈旧 → ERROR。 */
        CHECK(lea_revoked_generation_write(gpath, 1), "f01-empty-stale-setup-gen");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 1, NULL) == LEA_REVOCATION_ERROR, "f01-empty-stale-error");
        /* 文件缺失：首次安装（无世代、无历史）= 合法空表；有历史／有世代 = ERROR。 */
        remove(fpath);
        remove(gpath);
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 0, 0, NULL) == LEA_REVOCATION_NOT_REVOKED, "f01-missing-first-install-ok");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 0, 1, NULL) == LEA_REVOCATION_ERROR, "f01-missing-with-history-error");
        CHECK(lea_revoked_generation_write(gpath, 2), "f01-missing-gen-setup");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 0, NULL) == LEA_REVOCATION_ERROR, "f01-missing-with-gen-error");
        remove(gpath);
        /* 半截行（末行无换行）→ ERROR 整份。 */
        CHECK(f01_write_text(fpath, "k_aaa1111111\nk_bbb2222222"), "f01-truncated-setup");
        CHECK(lea_revoked_generation_write(gpath, 3), "f01-truncated-setup-gen");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-truncated-line-error");
        /* 超长行（129 字节／200 字节）→ ERROR，不截断。 */
        {
            char longline[201];
            memset(longline, 'a', 129);
            longline[129] = '\n';
            CHECK(f01_write_raw(fpath, longline, 130), "f01-overlong-setup");
            CHECK(lea_revoked_check(fpath, "k_zzz9999999", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-overlong-129-error");
            memset(longline, 'a', 200);
            longline[200] = '\n';
            CHECK(f01_write_raw(fpath, longline, 201), "f01-overlong200-setup");
            CHECK(lea_revoked_check(fpath, "k_zzz9999999", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-overlong-200-error");
        }
        /* 非法字符行：行尾空格／CRLF／控制字符／NUL → ERROR 整份。 */
        CHECK(f01_write_text(fpath, "k_aaa1111111 \n"), "f01-space-setup");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-trailing-space-error");
        CHECK(f01_write_text(fpath, "k_aaa1111111\r\nk_bbb2222222\n"), "f01-crlf-setup");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-crlf-error");
        CHECK(f01_write_text(fpath, "k_aaa1111111\nk_bbb\x01" "2222222\n"), "f01-control-setup");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-control-char-error");
        {
            char nuldata[] = { 'k','_','a','a','a','1','1','1','1','1','1','1','\n',
                               'k','_','b','b','b','\0','2','2','2','2','2','2','2','\n' };
            CHECK(f01_write_raw(fpath, nuldata, sizeof(nuldata)), "f01-nul-setup");
            CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-nul-error");
        }
        /* 重复行 → ERROR。 */
        CHECK(f01_write_text(fpath, "k_aaa1111111\nk_aaa1111111\n"), "f01-dup-setup");
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 3, 1, NULL) == LEA_REVOCATION_ERROR, "f01-duplicate-error");
        /* 陈旧世代（快照 gen 1 < 已接受 2）→ ERROR；世代超前 → 通过且回填。 */
        CHECK(f01_write_text(fpath, "k_aaa1111111\n"), "f01-stale-setup");
        CHECK(lea_revoked_generation_write(gpath, 1), "f01-stale-setup-gen");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 1, NULL) == LEA_REVOCATION_ERROR, "f01-stale-gen-error");
        CHECK(lea_revoked_generation_write(gpath, 3), "f01-ahead-setup-gen");
        snap = -2;
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 1, &snap) == LEA_REVOCATION_NOT_REVOKED, "f01-gen-ahead-ok");
        CHECK(snap == 3, "f01-gen-ahead-snap");
        /* 世代文件损坏 → ERROR；世代丢失而本机已有接受历史 → ERROR。 */
        CHECK(f01_write_text(gpath, "abc\n"), "f01-gen-corrupt-setup");
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 1, NULL) == LEA_REVOCATION_ERROR, "f01-gen-corrupt-error");
        remove(gpath);
        CHECK(lea_revoked_check(fpath, "k_zzz9999999", 2, 1, NULL) == LEA_REVOCATION_ERROR, "f01-gen-missing-with-max-error");
        /* 无世代旧版非空快照（max=0）：兼容放行，回填世代 -1。 */
        snap = -2;
        CHECK(lea_revoked_check(fpath, "k_aaa1111111", 0, 0, &snap) == LEA_REVOCATION_REVOKED, "f01-legacy-no-gen-hit");
        CHECK(snap == -1, "f01-legacy-no-gen-snap-minus1");
        /* 超 512 行 → ERROR。 */
        {
            FILE *f = fopen(fpath, "w");
            CHECK(f != NULL, "f01-over-cap-setup");
            if (f) {
                for (int i = 0; i < 513; i++) fprintf(f, "k_%09d\n", i);
                fclose(f);
            }
            CHECK(lea_revoked_generation_write(gpath, 1), "f01-over-cap-setup-gen");
            CHECK(lea_revoked_check(fpath, "k_zzz9999999", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-over-cap-error");
        }
        /* 路径是目录 → ERROR（读不到）。 */
        mkdir("/tmp/f01-asan-dir", 0755);
        CHECK(lea_revoked_check("/tmp/f01-asan-dir", "k_zzz9999999", 0, 0, NULL) == LEA_REVOCATION_ERROR, "f01-dir-as-file-error");
        rmdir("/tmp/f01-asan-dir");
        /* 只读目录里的文件仍可读：只读磁盘不得把读路径变成 ERROR。 */
        {
            const char *dir = "/tmp/f01-rodir";
            char rp[256], rg[256];
            mkdir(dir, 0755);
            snprintf(rp, sizeof(rp), "%s/revoked_keys.txt", dir);
            snprintf(rg, sizeof(rg), "%s/revoked_keys.gen", dir);
            CHECK(f01_write_text(rp, "k_aaa1111111\n"), "f01-rodir-setup");
            CHECK(lea_revoked_generation_write(rg, 1), "f01-rodir-setup-gen");
            chmod(dir, 0555);
            CHECK(lea_revoked_check(rp, "k_zzz9999999", 1, 1, NULL) == LEA_REVOCATION_NOT_REVOKED, "f01-readonly-dir-reads-ok");
            chmod(dir, 0755);
            remove(rp);
            remove(rg);
            rmdir(dir);
        }
        /* 拒绝读取（chmod 000）：root 下仍可读则跳过（沙箱以 root 跑）。 */
        CHECK(f01_write_text(fpath, "k_aaa1111111\n"), "f01-unreadable-setup");
        CHECK(lea_revoked_generation_write(gpath, 1), "f01-unreadable-setup-gen");
        chmod(fpath, 0000);
        if (access(fpath, R_OK) != 0) {
            CHECK(lea_revoked_check(fpath, "k_zzz9999999", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-unreadable-error");
        } else {
            printf("SKIP f01-unreadable-error (running as root, chmod 000 still readable)\n");
        }
        chmod(fpath, 0644);
        /* 非法 api_key_id → ERROR（防御性 fail-closed）。 */
        CHECK(lea_revoked_check(fpath, NULL, 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-null-key-id-error");
        CHECK(lea_revoked_check(fpath, "", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-empty-key-id-error");
        CHECK(lea_revoked_check(fpath, "short", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-short-key-id-error");
        CHECK(lea_revoked_check(fpath, "bad id!", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01-bad-key-id-error");
        /* 三态 → 错误码全映射（两处调用点共用的唯一映射函数）。 */
        CHECK(lea_revocation_error_code(LEA_REVOCATION_NOT_REVOKED) == NULL, "f01-map-not-revoked-null");
        CHECK_STR_EQ(lea_revocation_error_code(LEA_REVOCATION_REVOKED), "QFR_API_KEY_REVOKED", "f01-map-revoked");
        CHECK_STR_EQ(lea_revocation_error_code(LEA_REVOCATION_ERROR), "QFR_LEA_REVOCATION_UNAVAILABLE", "f01-map-error");
        CHECK_STR_EQ(lea_revocation_error_code((lea_revocation_status_t)99), "QFR_LEA_REVOCATION_UNAVAILABLE", "f01-map-unknown-fail-closed");
        /* 新错误码不可重试。 */
        CHECK(!lea_error_retryable(LEA_ERR_REVOCATION_UNAVAILABLE), "f01-new-code-not-retryable");
        CHECK(!lea_error_retryable(LEA_ERR_KEY_REVOKED), "f01-revoked-not-retryable");
        /* ---------- .gen 缺失 fail-open 窗口：迁移标记（DS-Q4） ----------
         * 标记 revoked_keys.migrated，内容严格为 "1\n"（schema v1），含义
         * “本安装的吊销世代状态已建立（首次安装初始化或旧版迁移）”。 */
        {
            char mpath[512];
            /* A. 标记助手：路径派生（有／无 .txt 后缀）／写读往返／缺失／坏内容／空文件。 */
            CHECK(lea_revoked_migrated_path(fpath, mpath, sizeof(mpath)) && strcmp(mpath, "/tmp/f01-revoked.migrated") == 0, "f01m-migrated-path-txt");
            CHECK(lea_revoked_migrated_path("/tmp/x/table", mpath, sizeof(mpath)) && strcmp(mpath, "/tmp/x/table.migrated") == 0, "f01m-migrated-path-append");
            CHECK(lea_revoked_migrated_path(fpath, mpath, sizeof(mpath)), "f01m-migrated-path-ok");
            remove(mpath);
            CHECK(lea_revoked_migrated_write(mpath), "f01m-migrated-write-ok");
            CHECK(lea_revoked_migrated_read(mpath) == 1, "f01m-migrated-read-ok");
            remove(mpath);
            CHECK(lea_revoked_migrated_read(mpath) == 0, "f01m-migrated-read-missing");
            CHECK(f01_write_text(mpath, "abc\n"), "f01m-migrated-bad-setup");
            CHECK(lea_revoked_migrated_read(mpath) == -1, "f01m-migrated-read-bad");
            CHECK(f01_write_text(mpath, ""), "f01m-migrated-empty-setup");
            CHECK(lea_revoked_migrated_read(mpath) == -1, "f01m-migrated-read-empty");
            remove(mpath);
            /* B. 迁移决策（纯函数）：snap>=0 放行；snap==-1 一律 DEGRADED
             * （X-01，站长 2026-11-15 亲令严格 fail-closed：取消自动迁移，
             * 无 .gen 的旧版快照不再返回 1，须管理员跑显式迁移工具）。 */
            CHECK(lea_revoked_migration_decision(0, 0, 3) == 0, "f01m-decision-snap-ok");
            CHECK(lea_revoked_migration_decision(0, 0, -1) == -1, "f01m-decision-need-migrate-degraded");
            CHECK(lea_revoked_migration_decision(0, 1, -1) == -1, "f01m-decision-migrated-degraded");
            CHECK(lea_revoked_migration_decision(1, 0, -1) == -1, "f01m-decision-gen-present-degraded");
            CHECK(lea_revoked_migration_decision(1, 1, -1) == -1, "f01m-decision-gen-present-migrated-degraded");
            /* C. 验证器在迁移相关状态下的行为（兼容语义故意保留）：
             * 无 sidecar＋max=0＋has_history=1＋合法非空表 → 仍返回 1 且
             * snap==-1：显式迁移工具先靠它验证旧快照合法，再迁移；改了
             * 它就断了旧版升级。无 sidecar＋max=1 → ERROR（迁移后运行时
             * 防线：.gen 在运行中丢失时 key_revocation_check 同样 ERROR）。 */
            remove(gpath);
            CHECK(f01_write_text(fpath, "k_aaa1111111\n"), "f01m-legacy-compat-setup");
            snap = -2;
            CHECK(lea_revoked_validate_snapshot(fpath, 0, 1, &snap) && snap == -1, "f01m-legacy-compat-validate");
            CHECK(lea_revoked_check(fpath, "k_zzz9999999", 1, 1, NULL) == LEA_REVOCATION_ERROR, "f01m-max1-no-sidecar-error");
            /* .gen 不可读（EACCES）时 generation_read 返回 0：root 下仍可读
             * 则跳过（沙箱以 root 跑），待 11/16 真机补验。 */
            CHECK(lea_revoked_generation_write(gpath, 3), "f01m-gen-unreadable-setup");
            chmod(gpath, 0000);
            if (geteuid() == 0) {
                printf("SKIP f01m-gen-unreadable-error (running as root, chmod 000 still readable)\n");
            } else {
                long long gv = -1;
                CHECK(!lea_revoked_generation_read(gpath, &gv), "f01m-gen-unreadable-error");
            }
            chmod(gpath, 0644);
            remove(mpath);
        }
        remove(fpath);
        remove(gpath);
    }

    /* ---------- #1 版本化：世代文件读写与带世代合并 ----------
     * 世代文件 revoked_keys.gen 与表文件同目录；旧 generation 直写拒绝
     * （不写盘、世代不动），新 generation 接受（合并＋推进世代），缺失
     * generation 走无版本合并（不碰世代文件），世代文件损坏即整单拒绝。 */
    {
        const char *vpath = "/tmp/m17-revoked-ver.txt";
        char vgen[512];
        long long gv = -1;
        /* 世代路径派生：.txt→.gen；无后缀追加；大小写不敏感；缓冲不足拒绝。 */
        CHECK(lea_revoked_gen_path(vpath, vgen, sizeof(vgen)) && strcmp(vgen, "/tmp/m17-revoked-ver.gen") == 0, "gen-path-txt");
        CHECK(lea_revoked_gen_path("/tmp/x/revoked_keys.TXT", vgen, sizeof(vgen)) && strcmp(vgen, "/tmp/x/revoked_keys.gen") == 0, "gen-path-txt-upper");
        CHECK(lea_revoked_gen_path("/tmp/x/table", vgen, sizeof(vgen)) && strcmp(vgen, "/tmp/x/table.gen") == 0, "gen-path-append");
        CHECK(!lea_revoked_gen_path(vpath, vgen, 8), "gen-path-small-buf-rejected");
        CHECK(!lea_revoked_gen_path(NULL, vgen, sizeof(vgen)), "gen-path-null-rejected");
        remove(vpath);
        remove("/tmp/m17-revoked-ver.gen");
        /* 缺失世代文件读作 0；写读往返；负数拒绝写。 */
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 0, "gen-read-missing-zero");
        CHECK(lea_revoked_generation_write("/tmp/m17-revoked-ver.gen", 7), "gen-write-ok");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 7, "gen-read-roundtrip");
        CHECK(!lea_revoked_generation_write("/tmp/m17-revoked-ver.gen", -1), "gen-write-negative-rejected");
        /* 损坏内容一律拒绝读：非数字／带尾巴／空文件／超长行。 */
        {
            FILE *f = fopen("/tmp/m17-revoked-ver.gen", "w");
            if (f) { fputs("abc\n", f); fclose(f); }
        }
        CHECK(!lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv), "gen-read-alpha-rejected");
        {
            FILE *f = fopen("/tmp/m17-revoked-ver.gen", "w");
            if (f) { fputs("12x\n", f); fclose(f); }
        }
        CHECK(!lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv), "gen-read-trailing-junk-rejected");
        {
            FILE *f = fopen("/tmp/m17-revoked-ver.gen", "w");
            if (f) { fputs("7\nEXTRA\n", f); fclose(f); }
        }
        CHECK(!lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv), "gen-read-extra-line-rejected");
        {
            FILE *f = fopen("/tmp/m17-revoked-ver.gen", "w");
            if (f) fclose(f);
        }
        CHECK(!lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv), "gen-read-empty-rejected");
        /* 只向前推进：更小即无操作成功，世代不动；更大才写盘。 */
        CHECK(lea_revoked_generation_write("/tmp/m17-revoked-ver.gen", 5), "gen-advance-setup");
        CHECK(lea_revoked_generation_advance("/tmp/m17-revoked-ver.gen", 3), "gen-advance-older-ok");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 5, "gen-advance-older-no-regress");
        CHECK(lea_revoked_generation_advance("/tmp/m17-revoked-ver.gen", 9), "gen-advance-newer-ok");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 9, "gen-advance-newer-writes");
        /* 新 generation 接受：合并＋推进世代。 */
        const char *vinit[] = { "k_aaa1111111", "k_bbb2222222" };
        CHECK(lea_revoked_write(vpath, vinit, 2), "gen-merge-setup");
        CHECK(lea_revoked_generation_write("/tmp/m17-revoked-ver.gen", 5), "gen-merge-setup-gen");
        const char *vinc[] = { "k_ccc3333333" };
        int vstale = -1;
        CHECK(lea_revoked_merge_with_generation(vpath, vinc, 1, 6, &vstale), "gen-merge-new-ok");
        CHECK(vstale == 0, "gen-merge-new-not-stale");
        {
            FILE *f = fopen(vpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen-merge-new-table");
        }
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 6, "gen-merge-new-gen");
        /* 旧 generation 直写拒绝：不写盘、世代不动、*out_stale 置 1。 */
        const char *vold[] = { "k_ddd4444444" };
        vstale = 0;
        CHECK(!lea_revoked_merge_with_generation(vpath, vold, 1, 3, &vstale), "gen-merge-stale-rejected");
        CHECK(vstale == 1, "gen-merge-stale-flag");
        {
            FILE *f = fopen(vpath, "r");
            char content[256] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\n") == 0, "gen-merge-stale-keeps-file");
        }
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 6, "gen-merge-stale-keeps-gen");
        /* 等值 generation 是幂等重发：接受，世代不动。 */
        CHECK(lea_revoked_merge_with_generation(vpath, vold, 1, 6, &vstale), "gen-merge-equal-ok");
        CHECK(vstale == 0, "gen-merge-equal-not-stale");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 6, "gen-merge-equal-keeps-gen");
        /* 缺失 generation（-1）走无版本合并：表照常合并，世代文件不动。 */
        const char *vmiss[] = { "k_eee5555555" };
        CHECK(lea_revoked_merge_with_generation(vpath, vmiss, 1, -1, NULL), "gen-merge-missing-ok");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 6, "gen-merge-missing-keeps-gen");
        /* 世代文件损坏即整单拒绝、表不动。 */
        {
            FILE *f = fopen("/tmp/m17-revoked-ver.gen", "w");
            if (f) { fputs("zz\n", f); fclose(f); }
        }
        CHECK(!lea_revoked_merge_with_generation(vpath, vinc, 1, 9, NULL), "gen-merge-corrupt-gen-rejected");
        {
            FILE *f = fopen(vpath, "r");
            char content[512] = { 0 };
            size_t r = f ? fread(content, 1, sizeof(content) - 1, f) : 0;
            if (f) fclose(f);
            content[r] = '\0';
            CHECK(strcmp(content, "k_aaa1111111\nk_bbb2222222\nk_ccc3333333\nk_ddd4444444\nk_eee5555555\n") == 0, "gen-merge-corrupt-keeps-file");
        }
        /* 空集＋世代：只推进世代，不动表。 */
        CHECK(lea_revoked_generation_write("/tmp/m17-revoked-ver.gen", 6), "gen-merge-empty-setup");
        CHECK(lea_revoked_merge_with_generation(vpath, NULL, 0, 8, NULL), "gen-merge-empty-ok");
        CHECK(lea_revoked_generation_read("/tmp/m17-revoked-ver.gen", &gv) && gv == 8, "gen-merge-empty-advances-gen");
        remove(vpath);
        remove("/tmp/m17-revoked-ver.gen");
    }

    /* ---------- #1 版本化：lea_json_top_level_long 三态 ----------
     * 1=解析成功、0=成员缺失、-1=成员存在但非法（字符串／小数／重复键／
     * 嵌套／尾部垃圾／溢出）。调用方须区分缺失与非法。 */
    {
        long long v = -999;
        CHECK(lea_json_top_level_long("{\"generation\":7}", "generation", &v) == 1 && v == 7, "top-long-ok");
        v = -999;
        CHECK(lea_json_top_level_long("{\"generation\": 7 }", "generation", &v) == 1 && v == 7, "top-long-spaced");
        v = -999;
        CHECK(lea_json_top_level_long("{\"generation\":-3}", "generation", &v) == 1 && v == -3, "top-long-negative-parsed");
        CHECK(lea_json_top_level_long("{\"generation\":\"7\"}", "generation", &v) == -1, "top-long-string-invalid");
        CHECK(lea_json_top_level_long("{\"generation\":7.5}", "generation", &v) == -1, "top-long-float-invalid");
        CHECK(lea_json_top_level_long("{\"generation\":7,\"generation\":8}", "generation", &v) == -1, "top-long-duplicate-invalid");
        CHECK(lea_json_top_level_long("{\"a\":{\"generation\":7}}", "generation", &v) == 0, "top-long-nested-missing");
        CHECK(lea_json_top_level_long("{\"other\":1}", "generation", &v) == 0, "top-long-missing");
        CHECK(lea_json_top_level_long("{\"generation\":7} garbage", "generation", &v) == -1, "top-long-trailing-invalid");
        CHECK(lea_json_top_level_long("{\"generation\":9999999999999999999999}", "generation", &v) == -1, "top-long-overflow-invalid");
        CHECK(lea_json_top_level_long(NULL, "generation", &v) == -1, "top-long-null-invalid");
        CHECK(lea_json_top_level_long("{\"generation\":7}", "generation", NULL) == -1, "top-long-null-out-invalid");
    }

    /* ---------- execute_item USH 分支 ok 判定：须含 ok 字段才采信 ----------
     * execute_item 本体在 QFRLEA.c（Windows 服务，Linux 沙箱跑不到），
     * 判定规则抽为 lea_ush_response_ok（lea_protocol.c，H08
     * json_find_member 严格顶层解析）后在此覆盖：垃圾／截断（含无闭合
     * {"ok":true）／无 ok 字段／ok 为字符串／嵌套 ok／字符串值内伪装
     * "ok":true／重复 ok 键／尾部垃圾均不采信（判失败），ok:true／
     * ok:false 各判对；末尾换行（USH 行响应可能带 \n）照常采信。 */
    {
        int v = -1;
        CHECK(!lea_ush_response_ok("garbage-not-json", &v) && v == -1, "ush-ok-garbage-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":tr", &v) && v == -1, "ush-ok-truncated-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":true", &v) && v == -1, "ush-ok-unclosed-true-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":false", &v) && v == -1, "ush-ok-unclosed-false-fails");
        CHECK(!lea_ush_response_ok("{\"code\":\"QFR_OK\",\"result\":\"done\"}", &v) && v == -1, "ush-ok-missing-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":\"true\",\"code\":\"QFR_OK\"}", &v) && v == -1, "ush-ok-string-fails");
        CHECK(!lea_ush_response_ok("{\"code\":\"x\",\"params\":{\"ok\":true}}", &v) && v == -1, "ush-ok-nested-fails");
        CHECK(!lea_ush_response_ok("{\"msg\":\"\\\"ok\\\":true\"}", &v) && v == -1, "ush-ok-in-string-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":true,\"ok\":false}", &v) && v == -1, "ush-ok-duplicate-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":true} garbage", &v) && v == -1, "ush-ok-trailing-garbage-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":true,}", &v) && v == -1, "ush-ok-trailing-comma-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":truex}", &v) && v == -1, "ush-ok-bad-literal-fails");
        CHECK(!lea_ush_response_ok(NULL, &v) && v == -1, "ush-ok-null-fails");
        CHECK(!lea_ush_response_ok("{\"ok\":true}", NULL), "ush-ok-null-out-fails");
        v = -1;
        CHECK(lea_ush_response_ok("{\"ok\": true }", &v) && v == 1, "ush-ok-true-spaced");
        v = -1;
        CHECK(lea_ush_response_ok("{\"ok\":true,\"code\":\"QFR_OK\"}", &v) && v == 1, "ush-ok-true");
        v = -1;
        CHECK(lea_ush_response_ok("{\"ok\":false,\"code\":\"QFR_LEA_EXEC_FAILED\"}", &v) && v == 0, "ush-ok-false");
        v = -1;
        CHECK(lea_ush_response_ok("{\"ok\":true}\n", &v) && v == 1, "ush-ok-true-trailing-newline");
    }

    /* ---------- #26 幂等表超 4MB 仍持久化（流式写盘＋逐行加载） ---------- */
    {
        static lea_idem_t t26;
        static lea_idem_t t26b;
        lea_idem_init(&t26);
        /* 每条 result 约 7900 字节、700 条 ≈ 5.6MB（> 旧 4MB 缓冲）。 */
        char big_result[8100];
        {
            int pn = snprintf(big_result, sizeof(big_result),
                "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r26\",\"retryable\":false,"
                "\"detail\":\"\",\"result\":{\"x\":\"");
            memset(big_result + pn, 'a', 7800);
            big_result[pn + 7800] = '\0';
            strcat(big_result, "\"}}");
        }
        int created = 0;
        for (int i = 0; i < 700; i++) {
            char key[32];
            snprintf(key, sizeof(key), "key-%04d", i);
            lea_idem_entry_t *e = lea_idem_get_or_create(&t26, "node-1", "alice", key, 0, now);
            if (!e) break;
            lea_idem_set_status(&t26, e, LEA_IDEM_SUCCEEDED, big_result, now);
            created++;
        }
        CHECK(created == 700 && t26.count == 700, "m26-create-700");
        /* 旧路（4MB 内存缓冲）装不下：返回 0；新路（流式写文件）必须成功。 */
        static char buf4m[4 * 1024 * 1024];
        CHECK(!lea_idem_save_text(&t26, buf4m, sizeof(buf4m)), "m26-save-text-4mb-overflow");
        const char *path26 = "/tmp/m26-idem.jsonl";
        remove(path26);
        FILE *f = fopen(path26, "w");
        CHECK(f != NULL, "m26-open");
        int skipped = -1;
        int okw = f ? lea_idem_save_to_file(&t26, f, &skipped) : 0;
        if (f) fclose(f);
        CHECK(okw && skipped == 0, "m26-save-to-file");
        long fsz = 0;
        {
            FILE *fr = fopen(path26, "rb");
            if (fr) { fseek(fr, 0, SEEK_END); fsz = ftell(fr); fclose(fr); }
        }
        CHECK(fsz > 4 * 1024 * 1024, "m26-file-over-4mb");
        /* 逐行加载回表：条数与终态结果完整。 */
        lea_idem_init(&t26b);
        {
            FILE *fr = fopen(path26, "r");
            CHECK(fr != NULL, "m26-reopen");
            char line[LEA_IDEM_RESULT_MAX + 512];
            while (fr && fgets(line, sizeof(line), fr)) {
                size_t len = strlen(line);
                while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r'))
                    line[--len] = '\0';
                if (len) lea_idem_load_line(&t26b, line);
            }
            if (fr) fclose(fr);
        }
        CHECK(t26b.count == 700, "m26-load-count-700");
        {
            lea_idem_entry_t *e = lea_idem_lookup(&t26b, "node-1", "alice", "key-0699");
            CHECK(e != NULL && e->status == LEA_IDEM_SUCCEEDED &&
                  strcmp(e->result, big_result) == 0, "m26-load-result-intact");
        }
        /* 坏行隔离：load_line 拒坏行、不改表。 */
        {
            int before = t26b.count;
            CHECK(!lea_idem_load_line(&t26b, "{\"device_id\":broken"), "m26-load-line-bad");
            CHECK(t26b.count == before, "m26-load-line-bad-keeps-table");
        }
        remove(path26);
    }

    /* ---------- 时间窗 #20：接收窗 = TTL 60s（不再是 30s） ---------- */
    {
        lea_envelope_t w;
        memset(&w, 0, sizeof(w));
        /* 签发 45s 前、TTL 60s：旧实现 skew 45 > 30 即拒，新实现放行。 */
        w.issued_at = now - 45; w.expires_at = now + 15;
        CHECK(lea_check_time_window(&w, now, NULL, 0), "tw20-45s-accepted");
        /* 签发 59s 前、TTL 60s：边界内放行。 */
        w.issued_at = now - 59; w.expires_at = now + 1;
        CHECK(lea_check_time_window(&w, now, NULL, 0), "tw20-59s-accepted");
        /* 签发 30s 后（时钟超前容限内）放行；31s 后拒绝。 */
        w.issued_at = now + 30; w.expires_at = now + 90;
        CHECK(lea_check_time_window(&w, now, NULL, 0), "tw20-future-30s-accepted");
        w.issued_at = now + 31; w.expires_at = now + 91;
        CHECK(!lea_check_time_window(&w, now, NULL, 0), "tw20-future-31s-rejected");
        /* 过期 31s（超 expires+30 容限）拒绝；过期 30s 内仍放行（旧口径）。 */
        w.issued_at = now - 61; w.expires_at = now - 31;
        CHECK(!lea_check_time_window(&w, now, NULL, 0), "tw20-expired-31s-rejected");
        w.issued_at = now - 60; w.expires_at = now - 30;
        CHECK(lea_check_time_window(&w, now, NULL, 0), "tw20-expired-30s-accepted");
        /* TTL 超 60s／为 0 拒绝。 */
        w.issued_at = now; w.expires_at = now + 61;
        CHECK(!lea_check_time_window(&w, now, NULL, 0), "tw20-ttl-61s-rejected");
        w.issued_at = now; w.expires_at = now;
        CHECK(!lea_check_time_window(&w, now, NULL, 0), "tw20-ttl-0-rejected");
        /* 端到端：信封解析层同样放行签发 45s 前的信封（旧实现解析即拒）。 */
        char env45[8192];
        make_envelope(env45, sizeof(env45), now - 45, "sys.info", "{}", 3,
                      "node-1", "alice", "idem-tw20", "nonce-tw20", "req-tw20",
                      "TEST-UNSIGNED");
        lea_envelope_t parsed;
        CHECK(lea_parse_envelope(env45, now, &parsed), "tw20-parse-45s-accepted");
    }

    /* ---------- 审计 #18：放不下即整行失败，不越界 ---------- */
    {
        lea_audit_event_t ev;
        memset(&ev, 0, sizeof(ev));
        ev.event = "execute";
        ev.trace_id = "trace-1";
        ev.request_id = "req-1";
        ev.account_id = "alice";
        ev.device_id = "node-1";
        ev.api_key_id = "key-abc12345";
        ev.key_prefix_redacted = "";
        ev.binding_epoch = 3;
        ev.command = "script.run";
        ev.params_hash = "deadbeef";
        ev.idempotency_key = "idem-1";
        ev.nonce = "nonce-1";
        ev.result = "ok";
        ev.error_code = "";
        ev.duration_ms = 12;
        ev.detail = "";
        char line[8192];
        CHECK(lea_audit_format_line(&ev, "2026-11-10T12:00:00+08:00", line, sizeof(line)),
              "audit18-normal-line-ok");
        /* 超长 detail（8000 字节）进 8192 缓冲：放不下，返回 0（旧实现
         * off 照涨、末尾 out[off] 写越界）。 */
        static char big_detail[8001];
        memset(big_detail, 'A', 8000);
        big_detail[8000] = '\0';
        ev.detail = big_detail;
        CHECK(!lea_audit_format_line(&ev, "2026-11-10T12:00:00+08:00", line, sizeof(line)),
              "audit18-oversize-detail-rejected");
        /* 小缓冲（256 字节下限）＋长字段：返回 0。 */
        static char big_account[301];
        memset(big_account, 'B', 300);
        big_account[300] = '\0';
        ev.detail = "";
        ev.account_id = big_account;
        char small[256];
        CHECK(!lea_audit_format_line(&ev, "2026-11-10T12:00:00+08:00", small, sizeof(small)),
              "audit18-small-buffer-rejected");
        /* 转义放大：detail 全是 '"'（转义后 2 倍），4096 缓冲放不下也须返回 0。 */
        static char quotes[4001];
        memset(quotes, '"', 4000);
        quotes[4000] = '\0';
        ev.account_id = "alice";
        ev.detail = quotes;
        char mid[4096];
        CHECK(!lea_audit_format_line(&ev, "2026-11-10T12:00:00+08:00", mid, sizeof(mid)),
              "audit18-escape-expansion-rejected");
        /* lea_json_escape_into 入口防线：off 已到顶时直接失败（空串也
         * 不得走到末尾 buf[o]='\0' 越界写 1 字节）。 */
        char escbuf[8] = "1234567";
        size_t eoff = 8;
        CHECK(!lea_json_escape_into(escbuf, sizeof(escbuf), &eoff, ""), "audit18-escape-off-at-end-rejected");
        CHECK(eoff == 8, "audit18-escape-off-unchanged");
    }

    /* ---------- 流式 SHA-256 #21② ---------- */
    {
        char hex[65];
        lea_sha256_ctx_t ctx;
        lea_sha256_init(&ctx);
        lea_sha256_update(&ctx, (const unsigned char *)"a", 1);
        lea_sha256_update(&ctx, (const unsigned char *)"bc", 2);
        lea_sha256_final_hex(&ctx, hex);
        CHECK_STR_EQ(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256-stream-abc");
        lea_sha256_init(&ctx);
        lea_sha256_final_hex(&ctx, hex);
        CHECK_STR_EQ(hex, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "sha256-stream-empty");
        lea_sha256_init(&ctx);
        lea_sha256_update(&ctx, (const unsigned char *)"abcdbcdecdefdefgefghfghighijhijkijkljklm", 40);
        lea_sha256_update(&ctx, (const unsigned char *)"klmnlmnomnopnopq", 16);
        lea_sha256_final_hex(&ctx, hex);
        CHECK_STR_EQ(hex, "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "sha256-stream-56byte");
    }

    /* ---------- r10 ui.tree 帧定界（LEA 侧②改良版） ---------- */
    /* 判定谓词：ush_forward 新逻辑每收一块即判“累计内容为完整 JSON
     * 文档且末字节为帧尾 '\n'”才停。以下用 lea_json_is_valid（与
     * 读循环同一谓词）＋ lea_ush_response_ok（终判）覆盖。 */
    {
        /* 忠实于 ush_uia.c 输出形态＋r9 实测头：head 以 "tree":\n 结尾，
         * 节点间 "\n"＋缩进，末尾 "]}}\n"（根节点闭合＋data 闭合＋外层闭合）。 */
        const char *tree_multi =
            "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r9-mwchlw6g9d8c31\","
            "\"duration_ms\":218,\"data\":{\"truncated\":false,\"nodes\":45,\"tree\":\n"
            "{\"name\":\"Program Manager\",\"control_type\":\"Pane\",\"control_type_id\":50033,"
            "\"automation_id\":\"\",\"class_name\":\"Progman\",\"rect\":[0,0,1024,768],"
            "\"enabled\":true,\"children\":[\n"
            "  {\"name\":\"Desktop\",\"control_type\":\"Pane\",\"control_type_id\":50033,"
            "\"automation_id\":\"\",\"class_name\":\"SHELLDLL_DefView\",\"rect\":[0,0,1024,768],"
            "\"enabled\":true,\"children\":[\n"
            "    {\"name\":\"Recycle Bin\",\"control_type\":\"ListItem\",\"control_type_id\":50007,"
            "\"automation_id\":\"\",\"class_name\":\"\",\"rect\":[10,10,80,90],"
            "\"enabled\":true,\"children\":[]}\n"
            "  ]},\n"
            "  {\"name\":\"Taskbar\",\"control_type\":\"ToolBar\",\"control_type_id\":50015,"
            "\"automation_id\":\"\",\"class_name\":\"Shell_TrayWnd\",\"rect\":[0,728,1024,40],"
            "\"enabled\":true,\"children\":[]}\n"
            "]}}}\n";
        int uok = 0;
        CHECK(lea_json_is_valid(tree_multi), "r10-tree-multiline-valid");
        CHECK(lea_ush_response_ok(tree_multi, &uok) && uok == 1, "r10-tree-multiline-ok-true");
        /* 旧逻辑输出：截断在首个 '\n'（即 "tree": 之后），r9 实测半行。 */
        const char *tree_trunc =
            "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r9-mwchlw6g9d8c31\","
            "\"duration_ms\":218,\"data\":{\"truncated\":false,\"nodes\":45,\"tree\":";
        CHECK(!lea_json_is_valid(tree_trunc), "r10-tree-truncated-invalid");
        CHECK(!lea_ush_response_ok(tree_trunc, &uok), "r10-tree-truncated-no-ok");
        /* 块边界恰停在 '}' 后、无帧尾 '\n'：谓词虽判完整，读循环仍须
         * 等帧尾（末字节非 '\n' 即继续读），防前缀完整提前停。 */
        static char tree_noeol[4096];
        size_t tl = strlen(tree_multi);
        CHECK(tl > 1 && tl < sizeof(tree_noeol), "r10-tree-fixture-size");
        memcpy(tree_noeol, tree_multi, tl - 1); /* 去掉末尾 '\n' */
        tree_noeol[tl - 1] = '\0';
        CHECK(lea_json_is_valid(tree_noeol), "r10-tree-noeol-still-valid");
        CHECK(tree_noeol[tl - 2] != '\n', "r10-tree-noeol-last-byte-not-nl");
        /* 单行快照响应：旧逻辑与新逻辑均一次通过（回归）。 */
        const char *snap_single =
            "{\"ok\":true,\"code\":\"done\",\"request_id\":\"r9-snap\","
            "\"duration_ms\":120,\"data\":{\"path\":\"ush-20261112-030259-681-12028.png\"}}\n";
        CHECK(lea_json_is_valid(snap_single), "r10-snap-single-valid");
        CHECK(lea_ush_response_ok(snap_single, &uok) && uok == 1, "r10-snap-single-ok-true");
        /* 非法输入一律不完整：垃圾／空／串内裸换行（控制符）／
         * 截断在值中间。 */
        CHECK(!lea_json_is_valid("not json\n"), "r10-garbage-invalid");
        CHECK(!lea_json_is_valid(""), "r10-empty-invalid");
        CHECK(!lea_json_is_valid("{\"ok\":true,\"code\":\"do\nne\"}\n"), "r10-raw-lf-in-string-invalid");
        CHECK(lea_json_is_valid("{\"ok\":true,\"code\":\"do\\nne\"}\n"), "r10-escaped-lf-in-string-valid");
        CHECK(!lea_json_is_valid("{\"ok\":true,\"code\":\"done\",\"data\":{\"a\":[1,2,"), "r10-mid-value-truncated-invalid");
        /* 12 层嵌套 children：tree max_depth 10 的实际嵌套（约 23 层）
         * 远在解析器 64 层上限内。 */
        static char deep[4096];
        size_t doff = 0;
        doff += (size_t)snprintf(deep + doff, sizeof(deep) - doff, "{\"ok\":true,\"data\":");
        for (int i = 0; i < 12; i++)
            doff += (size_t)snprintf(deep + doff, sizeof(deep) - doff, "{\"children\":[");
        doff += (size_t)snprintf(deep + doff, sizeof(deep) - doff, "{}");
        for (int i = 0; i < 12; i++)
            doff += (size_t)snprintf(deep + doff, sizeof(deep) - doff, "]}");
        doff += (size_t)snprintf(deep + doff, sizeof(deep) - doff, "}\n");
        CHECK(doff < sizeof(deep), "r10-deep-fixture-size");
        CHECK(lea_json_is_valid(deep), "r10-deep-12-valid");
    }

    /* ---------- A1：首装服务子命令纯函数（lea_install.c） ---------- */
    {
        /* 版本比较：升级判据（包内 version.txt vs 注册表版本）。 */
        CHECK(lea_version_compare("3.0.0", "3.0.0") == 0, "a1-ver-eq");
        CHECK(lea_version_compare("3.0.1", "3.0.0") > 0, "a1-ver-newer");
        CHECK(lea_version_compare("3.0.0", "3.0.1") < 0, "a1-ver-older");
        CHECK(lea_version_compare("3.0.0", "3.0") == 0, "a1-ver-trailing-zero");
        CHECK(lea_version_compare("3.0.0.1", "3.0.0") > 0, "a1-ver-extra-seg");
        CHECK(lea_version_compare("3.0", "3.0.0.1") < 0, "a1-ver-missing-seg");
        CHECK(lea_version_compare("0.1.0", "0.1.0") == 0, "a1-ver-lea-010");
        CHECK(lea_version_compare(NULL, "0.1.0") < 0, "a1-ver-null-is-zero");
        CHECK(lea_version_compare("", "") == 0, "a1-ver-empty-eq");
        CHECK(lea_version_compare("10.0.0", "9.9.9") > 0, "a1-ver-numeric-not-lexical");

        /* 清单行解析（sha256sum 格式）。 */
        char mh[65] = { 0 }, mp[1024] = { 0 };
        const char *good = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  QFRLEA.exe";
        CHECK(lea_parse_manifest_line(good, mh, sizeof(mh), mp, sizeof(mp)) == 1, "a1-manifest-good");
        CHECK_STR_EQ(mh, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "a1-manifest-hash");
        CHECK_STR_EQ(mp, "QFRLEA.exe", "a1-manifest-path");
        CHECK(lea_parse_manifest_line(
            "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855  LEA/QFRLEA.exe",
            mh, sizeof(mh), mp, sizeof(mp)) == 1, "a1-manifest-upper-hex-slash");
        CHECK_STR_EQ(mh, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "a1-manifest-hash-lowercased");
        CHECK_STR_EQ(mp, "LEA/QFRLEA.exe", "a1-manifest-subdir");
        CHECK(lea_parse_manifest_line(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 *QFRemote.exe",
            mh, sizeof(mh), mp, sizeof(mp)) == 1, "a1-manifest-star-marker");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb924  QFRLEA.exe", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-short-hash");
        CHECK(!lea_parse_manifest_line("zzzzc44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  QFRLEA.exe", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-nonhex");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  /etc/passwd", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-absolute-path");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  ../evil.exe", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-dotdot");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  LEA/../../evil.exe", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-dotdot-mid");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-no-path");
        CHECK(!lea_parse_manifest_line("", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-empty");
        CHECK(!lea_parse_manifest_line("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  C:\\evil.exe", mh, sizeof(mh), mp, sizeof(mp)), "a1-manifest-drive-path");

        /* 子命令集合封闭：服务子命令＋S-021 本机控制子命令，其余一律不是
         *（防以后有人把 --install-service 顺手挂进别的分发）。 */
        CHECK(lea_is_service_subcommand("--install-service"), "a1-subcmd-install");
        CHECK(lea_is_service_subcommand("--repair"), "a1-subcmd-repair");
        CHECK(lea_is_service_subcommand("--uninstall-service"), "a1-subcmd-uninstall");
        CHECK(lea_is_service_subcommand("--verify-manifest"), "a1-subcmd-verify");
        CHECK(lea_is_service_subcommand("--status"), "s021-subcmd-status");
        CHECK(lea_is_service_subcommand("--pause"), "s021-subcmd-pause");
        CHECK(lea_is_service_subcommand("--resume"), "s021-subcmd-resume");
        CHECK(lea_is_service_subcommand("--revoke-all-keys"), "s021-subcmd-revoke-all");
        CHECK(lea_is_service_subcommand("--authorize-dangerous"), "s021-subcmd-authorize");
        CHECK(lea_is_service_subcommand("--revoke-dangerous-consent"), "s021-subcmd-revoke-consent");
        CHECK(lea_is_local_control_subcommand("--status"), "s021-local-only-status");
        CHECK(!lea_is_local_control_subcommand("--install-service"), "s021-local-not-install");
        CHECK(!lea_is_local_control_subcommand("--internal"), "s021-local-not-internal");
        CHECK(!lea_is_service_subcommand("debug"), "a1-subcmd-debug-not-service");
        CHECK(!lea_is_service_subcommand("--internal"), "a1-subcmd-internal-not-service");
        CHECK(!lea_is_service_subcommand(NULL), "a1-subcmd-null-not-service");
        CHECK(!lea_is_service_subcommand(""), "a1-subcmd-empty-not-service");
    }

    /* ---------- B1：通道自愈（PLAN §2 B1） ---------- */
    {
        /* 命令分级：L0 控制／健康、L1 普通、L2 长／危险；未知 -1。 */
        CHECK(lea_command_tier("sys.info") == 0, "b1-tier-sys-info-0");
        CHECK(lea_command_tier("sys.ping") == 0, "b1-tier-sys-ping-0");
        CHECK(lea_command_tier("sys.reset") == 0, "b1-tier-sys-reset-0");
        CHECK(lea_command_tier("app.open") == 1, "b1-tier-app-open-1");
        CHECK(lea_command_tier("app.close") == 1, "b1-tier-app-close-1");
        CHECK(lea_command_tier("ui.click") == 1, "b1-tier-ui-click-1");
        CHECK(lea_command_tier("ui.input") == 1, "b1-tier-ui-input-1");
        CHECK(lea_command_tier("ui.snapshot") == 1, "b1-tier-ui-snapshot-1");
        CHECK(lea_command_tier("ui.tree") == 1, "b1-tier-ui-tree-1");
        CHECK(lea_command_tier("file.read") == 1, "b1-tier-file-read-1");
        CHECK(lea_command_tier("script.run") == 2, "b1-tier-script-run-2");
        CHECK(lea_command_tier("file.write") == 2, "b1-tier-file-write-2");
        CHECK(lea_command_tier("rm.everything") == -1, "b1-tier-unknown-minus-1");
        CHECK(lea_command_tier(NULL) == -1, "b1-tier-null-minus-1");

        /* sys.ping／sys.reset 进命令表：内联执行、非危险、默认 5s／上限 8s。 */
        {
            const lea_command_spec_t *sp = lea_command_spec("sys.ping");
            CHECK(sp && sp->executor == LEA_EXEC_INLINE, "b1-spec-ping-inline");
            CHECK(sp && sp->default_timeout_ms == 5000, "b1-spec-ping-timeout-5s");
            CHECK(sp && sp->max_timeout_ms == 8000, "b1-spec-ping-max-8s");
            CHECK(sp && !sp->dangerous, "b1-spec-ping-not-dangerous");
            CHECK(sp && sp->tier == 0, "b1-spec-ping-tier-0");
            sp = lea_command_spec("sys.reset");
            CHECK(sp && sp->executor == LEA_EXEC_INLINE, "b1-spec-reset-inline");
            CHECK(sp && !sp->dangerous, "b1-spec-reset-not-dangerous");
            CHECK(sp && sp->tier == 0, "b1-spec-reset-tier-0");
        }

        /* job 强杀 deadline = min(有效超时, 本级上限)。 */
        {
            lea_envelope_t e = { 0 };
            snprintf(e.command, sizeof(e.command), "sys.info");
            e.timeout_ms = 5000; e.has_timeout = 1;
            CHECK(lea_job_deadline_ms(&e) == 5000, "b1-deadline-l0-min");
            snprintf(e.command, sizeof(e.command), "ui.click");
            e.timeout_ms = 15000; e.has_timeout = 1;
            CHECK(lea_job_deadline_ms(&e) == 8000, "b1-deadline-l1-capped-8s");
            snprintf(e.command, sizeof(e.command), "script.run");
            e.timeout_ms = 300000; e.has_timeout = 1;
            CHECK(lea_job_deadline_ms(&e) == 120000, "b1-deadline-l2-capped-120s");
            e.timeout_ms = 5000; e.has_timeout = 1;
            CHECK(lea_job_deadline_ms(&e) == 5000, "b1-deadline-l2-not-raised");
            snprintf(e.command, sizeof(e.command), "rm.everything");
            e.timeout_ms = 5000; e.has_timeout = 1;
            CHECK(lea_job_deadline_ms(&e) == 5000, "b1-deadline-unknown-5s");
            /* deadline_ms 提示值：取 min(提示, 超时) 后再夹 tier 上限。 */
            snprintf(e.command, sizeof(e.command), "ui.click");
            e.timeout_ms = 15000; e.has_timeout = 1;
            e.deadline_ms = 3000; e.has_deadline = 1;
            CHECK(lea_job_deadline_ms(&e) == 3000, "b1-deadline-hint-shorter-wins");
            e.deadline_ms = 120000; e.has_deadline = 1;
            CHECK(lea_job_deadline_ms(&e) == 8000, "b1-deadline-hint-capped-by-tier");
            e.has_deadline = 0; e.deadline_ms = 0;
            CHECK(lea_job_deadline_ms(&e) == 8000, "b1-deadline-no-hint-falls-back");
        }

        /* 队列准入：深度 <8 放行，≥8 拒绝。 */
        CHECK(lea_queue_admit_ok(0), "b1-admit-depth-0");
        CHECK(lea_queue_admit_ok(7), "b1-admit-depth-7");
        CHECK(!lea_queue_admit_ok(8), "b1-admit-depth-8-full");
        CHECK(!lea_queue_admit_ok(100), "b1-admit-depth-100-full");
        CHECK(LEA_B1_QUEUE_MAX == 8, "b1-const-queue-max-8");
        CHECK(LEA_B1_TIER0_DEADLINE_MAX_MS == 8000, "b1-const-tier0-8s");
        CHECK(LEA_B1_TIER1_DEADLINE_MAX_MS == 8000, "b1-const-tier1-8s");
        CHECK(LEA_B1_TIER2_DEADLINE_MAX_MS == 120000, "b1-const-tier2-120s");
        CHECK(LEA_MAX_JOB_OUTPUT_BYTES == 262144, "b1-const-output-256k");

        /* params 布尔键判定（file.read recursive 拒绝用）。 */
        CHECK(lea_params_has_true("{\"recursive\":true}", "recursive"), "b1-params-recursive-true");
        CHECK(!lea_params_has_true("{\"recursive\":false}", "recursive"), "b1-params-recursive-false");
        CHECK(!lea_params_has_true("{}", "recursive"), "b1-params-recursive-missing");
        CHECK(!lea_params_has_true("{\"recursive\":\"true\"}", "recursive"), "b1-params-recursive-string");
        CHECK(!lea_params_has_true(NULL, "recursive"), "b1-params-null");
        CHECK(!lea_params_has_true("{\"other\":true}", "recursive"), "b1-params-other-key");

        /* RESET 可重试；TIMEOUT 不可重试（与旧口径一致）。 */
        CHECK(lea_error_retryable("QFR_LEA_RESET"), "b1-reset-retryable");
        CHECK(lea_error_retryable("QFR_LEA_BINDING_PENDING"), "b1-binding-pending-retryable");
        CHECK(!lea_error_retryable("QFR_LEA_TIMEOUT"), "b1-timeout-not-retryable");
        CHECK(!lea_error_retryable(NULL), "b1-retryable-null");

        /* 信封 B1 字段解析：job_id／mode／deadline_ms。 */
        {
            char b1env[8192];
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0001\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-001\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0001\",\"command\":\"sys.info\",\"params\":{},"
                     "\"timeout_ms\":5000,\"job_id\":\"job_b1test00001\",\"mode\":\"sync\","
                     "\"deadline_ms\":5000,\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(lea_parse_envelope(b1env, now, &env), "b1-parse-fields-ok");
            CHECK_STR_EQ(env.job_id, "job_b1test00001", "b1-parse-job-id");
            CHECK_STR_EQ(env.mode, "sync", "b1-parse-mode-sync");
            CHECK(env.deadline_ms == 5000 && env.has_deadline, "b1-parse-deadline");
            /* async 模式同样通过。 */
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0002\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-002\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0002\",\"command\":\"script.run\",\"params\":{},"
                     "\"timeout_ms\":30000,\"job_id\":\"job_b1test00002\",\"mode\":\"async\","
                     "\"deadline_ms\":60000,\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(lea_parse_envelope(b1env, now, &env), "b1-parse-async-ok");
            CHECK_STR_EQ(env.mode, "async", "b1-parse-mode-async");
            CHECK(env.deadline_ms == 60000 && env.has_deadline, "b1-parse-deadline-60s");
            /* mode 非法即整单拒绝。 */
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0003\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-003\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0003\",\"command\":\"sys.info\",\"params\":{},"
                     "\"timeout_ms\":5000,\"mode\":\"weird\",\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(b1env, now, &env), "b1-parse-mode-bad-rejected");
            /* deadline_ms 越界（0／>120000）即整单拒绝。 */
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0004\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-004\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0004\",\"command\":\"sys.info\",\"params\":{},"
                     "\"timeout_ms\":5000,\"deadline_ms\":0,\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(b1env, now, &env), "b1-parse-deadline-0-rejected");
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0005\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-005\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0005\",\"command\":\"sys.info\",\"params\":{},"
                     "\"timeout_ms\":5000,\"deadline_ms\":120001,\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(b1env, now, &env), "b1-parse-deadline-over-rejected");
            /* job_id 含非法字符即整单拒绝。 */
            snprintf(b1env, sizeof(b1env),
                     "{\"version\":2,\"request_id\":\"req-b1-0006\",\"batch_id\":\"batch-0001\","
                     "\"seq\":1,\"device_id\":\"node-1\",\"account_id\":\"alice\","
                     "\"api_key_id\":\"key-abc12345\",\"binding_epoch\":3,\"grant_epoch\":1,"
                     "\"nonce\":\"nonce-b1-006\",\"issued_at\":%lld,\"expires_at\":%lld,"
                     "\"idempotency_key\":\"idem-b1-0006\",\"command\":\"sys.info\",\"params\":{},"
                     "\"timeout_ms\":5000,\"job_id\":\"job bad!\",\"signature\":\"TEST-UNSIGNED\"}",
                     now, now + 60);
            CHECK(!lea_parse_envelope(b1env, now, &env), "b1-parse-job-id-bad-rejected");
            /* 不带 B1 字段的老信封仍通过（向后兼容）。 */
            make_envelope(b1env, sizeof(b1env), now, "sys.info", "{}", 3, "node-1",
                          "alice", "idem-b1-0007", "nonce-b1-007", "req-b1-0007", "TEST-UNSIGNED");
            CHECK(lea_parse_envelope(b1env, now, &env), "b1-parse-legacy-ok");
            CHECK(env.job_id[0] == '\0' && env.mode[0] == '\0' && !env.has_deadline,
                  "b1-parse-legacy-defaults");
        }
    }

    /* ---------- S-022：取消状态机＋可取消性＋队列取消＋job 查询 ---------- */
    {
        /* 状态名往返 */
        CHECK_STR_EQ(lea_idem_status_name(LEA_IDEM_CANCEL_REQUESTED), "CANCEL_REQUESTED",
                     "s022-name-cancel-requested");
        CHECK_STR_EQ(lea_idem_status_name(LEA_IDEM_CANCELLING), "CANCELLING",
                     "s022-name-cancelling");
        CHECK_STR_EQ(lea_idem_status_name(LEA_IDEM_CANCELLED), "CANCELLED",
                     "s022-name-cancelled");
        CHECK(lea_idem_status_from_name("CANCEL_REQUESTED") == LEA_IDEM_CANCEL_REQUESTED,
              "s022-from-name-cancel-requested");
        CHECK(lea_idem_status_from_name("CANCELLING") == LEA_IDEM_CANCELLING,
              "s022-from-name-cancelling");
        CHECK(lea_idem_status_from_name("CANCELLED") == LEA_IDEM_CANCELLED,
              "s022-from-name-cancelled");
        /* 迁移表 */
        CHECK(lea_idem_transition_ok(LEA_IDEM_RECEIVED, LEA_IDEM_CANCELLED),
              "s022-trans-received-cancelled");
        CHECK(lea_idem_transition_ok(LEA_IDEM_RUNNING, LEA_IDEM_CANCEL_REQUESTED),
              "s022-trans-running-request");
        CHECK(lea_idem_transition_ok(LEA_IDEM_CANCEL_REQUESTED, LEA_IDEM_CANCELLING),
              "s022-trans-requested-cancelling");
        CHECK(lea_idem_transition_ok(LEA_IDEM_CANCELLING, LEA_IDEM_CANCELLED),
              "s022-trans-cancelling-cancelled");
        CHECK(lea_idem_transition_ok(LEA_IDEM_CANCEL_REQUESTED, LEA_IDEM_SUCCEEDED),
              "s022-trans-requested-natural-complete");
        CHECK(!lea_idem_transition_ok(LEA_IDEM_RUNNING, LEA_IDEM_CANCELLING),
              "s022-trans-running-cancelling-illegal");
        CHECK(!lea_idem_transition_ok(LEA_IDEM_SUCCEEDED, LEA_IDEM_CANCELLED),
              "s022-trans-succeeded-cancelled-illegal");
        CHECK(!lea_idem_transition_ok(LEA_IDEM_CANCELLED, LEA_IDEM_RUNNING),
              "s022-trans-cancelled-terminal");
        CHECK(!lea_idem_transition_ok(LEA_IDEM_FAILED, LEA_IDEM_CANCEL_REQUESTED),
              "s022-trans-failed-request-illegal");
        /* 取消三步 */
        static lea_idem_t tc;
        lea_idem_init(&tc);
        lea_idem_entry_t *ec = lea_idem_get_or_create(&tc, "node-1", "alice", "k-cancel-1", 0, now);
        CHECK(!lea_idem_request_cancel(&tc, ec, now),
              "s022-request-cancel-from-received-illegal");
        lea_idem_set_status(&tc, ec, LEA_IDEM_RUNNING, NULL, now);
        CHECK(lea_idem_request_cancel(&tc, ec, now) && ec->status == LEA_IDEM_CANCEL_REQUESTED,
              "s022-request-cancel-running-ok");
        CHECK(!lea_idem_request_cancel(&tc, ec, now),
              "s022-request-cancel-twice-illegal");
        CHECK(lea_idem_mark_cancelling(&tc, ec, now) && ec->status == LEA_IDEM_CANCELLING,
              "s022-mark-cancelling-ok");
        CHECK(lea_idem_mark_cancelled(&tc, ec, "{\"ok\":false,\"code\":\"QFR_LEA_CANCELLED\"}", now) &&
              ec->status == LEA_IDEM_CANCELLED,
              "s022-mark-cancelled-ok");
        CHECK(!lea_idem_mark_cancelled(&tc, ec, NULL, now),
              "s022-mark-cancelled-twice-illegal");
        CHECK(!lea_idem_request_cancel(&tc, ec, now),
              "s022-request-cancel-terminal-illegal");
        /* 排队取消路径：RUNNING 直接记 CANCELLED */
        lea_idem_entry_t *ec2 = lea_idem_get_or_create(&tc, "node-1", "alice", "k-cancel-2", 0, now);
        lea_idem_set_status(&tc, ec2, LEA_IDEM_RUNNING, NULL, now);
        CHECK(lea_idem_mark_cancelled(&tc, ec2, NULL, now) && ec2->status == LEA_IDEM_CANCELLED,
              "s022-mark-cancelled-from-running-ok");
        /* 崩溃恢复：取消未完成 → UNKNOWN；已取消不动 */
        lea_idem_entry_t *ec3 = lea_idem_get_or_create(&tc, "node-1", "alice", "k-cancel-3", 0, now);
        lea_idem_set_status(&tc, ec3, LEA_IDEM_RUNNING, NULL, now);
        lea_idem_request_cancel(&tc, ec3, now);
        lea_idem_entry_t *ec4 = lea_idem_get_or_create(&tc, "node-1", "alice", "k-cancel-4", 0, now);
        lea_idem_set_status(&tc, ec4, LEA_IDEM_RUNNING, NULL, now);
        lea_idem_request_cancel(&tc, ec4, now);
        lea_idem_mark_cancelling(&tc, ec4, now);
        CHECK(lea_idem_mark_crashed_unknown(&tc, now) == 2,
              "s022-crash-unknown-counts-cancel-states");
        CHECK(ec3->status == LEA_IDEM_UNKNOWN && ec4->status == LEA_IDEM_UNKNOWN,
              "s022-crash-unknown-cancel-states");
        CHECK(ec->status == LEA_IDEM_CANCELLED, "s022-crash-keeps-cancelled");
        /* CANCELLED 是终态，可被 prune 清理 */
        ec->updated_at = now - (31L * 86400);
        CHECK(lea_idem_prune(&tc, now) >= 1, "s022-prune-cancelled-terminal");
        /* 可取消性表 */
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "script.run", .params_raw = "{}" }),
              "s022-script-run-not-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "file.write", .params_raw = "{}" }),
              "s022-file-write-not-cancellable");
        CHECK(lea_command_is_cancellable(&(lea_envelope_t){ .command = "ui.click", .params_raw = "{}" }),
              "s022-ui-click-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "ui.click", .params_raw = "{\"dangerous\":true}" }),
              "s022-ui-click-dangerous-not-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "ui.input", .params_raw = "{\"dangerous\":true}" }),
              "s022-ui-input-dangerous-not-cancellable");
        CHECK(lea_command_is_cancellable(&(lea_envelope_t){ .command = "file.read", .params_raw = "{}" }),
              "s022-file-read-cancellable");
        CHECK(lea_command_is_cancellable(&(lea_envelope_t){ .command = "ui.snapshot", .params_raw = "{}" }),
              "s022-ui-snapshot-cancellable");
        CHECK(lea_command_is_cancellable(&(lea_envelope_t){ .command = "app.open", .params_raw = "{}" }),
              "s022-app-open-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "sys.info", .params_raw = "{}" }),
              "s022-sys-info-inline-not-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "sys.ping", .params_raw = "{}" }),
              "s022-sys-ping-inline-not-cancellable");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "no.such", .params_raw = "{}" }),
              "s022-unknown-not-cancellable");
        /* 队列按 job 查找与摘除 */
        static lea_queue_t qc;
        lea_queue_init(&qc);
        static lea_queue_item_t qi[3];
        memset(qi, 0, sizeof(qi));
        snprintf(qi[0].env.request_id, sizeof(qi[0].env.request_id), "%s", "req-s022-a");
        snprintf(qi[0].env.job_id, sizeof(qi[0].env.job_id), "%s", "job-s022-a");
        snprintf(qi[0].env.command, sizeof(qi[0].env.command), "%s", "ui.snapshot");
        qi[0].dangerous = 0;
        snprintf(qi[1].env.request_id, sizeof(qi[1].env.request_id), "%s", "req-s022-b");
        snprintf(qi[1].env.job_id, sizeof(qi[1].env.job_id), "%s", "job-s022-b");
        snprintf(qi[1].env.command, sizeof(qi[1].env.command), "%s", "script.run");
        qi[1].dangerous = 1;
        snprintf(qi[2].env.request_id, sizeof(qi[2].env.request_id), "%s", "req-s022-c");
        snprintf(qi[2].env.job_id, sizeof(qi[2].env.job_id), "%s", "");
        snprintf(qi[2].env.command, sizeof(qi[2].env.command), "%s", "file.read");
        qi[2].dangerous = 0;
        char qerr[64] = { 0 };
        CHECK(lea_queue_enqueue(&qc, &qi[0], qerr, sizeof(qerr)), "s022-enqueue-a");
        CHECK(lea_queue_enqueue(&qc, &qi[1], qerr, sizeof(qerr)), "s022-enqueue-b");
        CHECK(lea_queue_enqueue(&qc, &qi[2], qerr, sizeof(qerr)), "s022-enqueue-c");
        CHECK(lea_queue_find_by_request_id(&qc, "job-s022-a") == &qi[0],
              "s022-find-by-job-id");
        CHECK(lea_queue_find_by_request_id(&qc, "req-s022-c") == &qi[2],
              "s022-find-by-request-id-fallback");
        CHECK(lea_queue_find_by_request_id(&qc, "job-nope") == NULL,
              "s022-find-missing-null");
        CHECK(lea_queue_find_by_request_id(&qc, "") == NULL,
              "s022-find-empty-null");
        lea_queue_item_t *got = lea_queue_cancel_by_request_id(&qc, "job-s022-b");
        CHECK(got == &qi[1], "s022-cancel-danger-lane-item");
        CHECK(lea_queue_total(&qc) == 2, "s022-cancel-total-2");
        CHECK(lea_queue_dequeue(&qc) == &qi[0], "s022-dequeue-after-cancel-a");
        CHECK(lea_queue_dequeue(&qc) == &qi[2], "s022-dequeue-after-cancel-c");
        CHECK(lea_queue_cancel_by_request_id(&qc, "job-s022-a") == NULL,
              "s022-cancel-already-gone-null");
        /* 幂等 job 字段持久化往返＋旧行兼容 */
        static lea_idem_t tj, tj2;
        lea_idem_init(&tj);
        lea_idem_entry_t *ej = lea_idem_get_or_create(&tj, "node-1", "alice", "k-job-1", 0, now);
        snprintf(ej->request_id, sizeof(ej->request_id), "%s", "req-job-1");
        snprintf(ej->job_id, sizeof(ej->job_id), "%s", "job-1");
        snprintf(ej->command, sizeof(ej->command), "%s", "ui.snapshot");
        lea_idem_set_status(&tj, ej, LEA_IDEM_SUCCEEDED, "{\"ok\":true,\"code\":\"done\"}", now);
        static char jsaved[65536];
        CHECK(lea_idem_save_text(&tj, jsaved, sizeof(jsaved)), "s022-job-save-text");
        CHECK(strstr(jsaved, "\"job_id\":\"job-1\"") != NULL, "s022-job-saved-has-job-id");
        CHECK(strstr(jsaved, "\"command\":\"ui.snapshot\"") != NULL, "s022-job-saved-has-command");
        CHECK(lea_idem_load_text(&tj2, jsaved), "s022-job-load-text");
        lea_idem_entry_t *ej2 = lea_idem_lookup_by_job(&tj2, "job-1");
        CHECK(ej2 != NULL && strcmp(ej2->request_id, "req-job-1") == 0 &&
              strcmp(ej2->command, "ui.snapshot") == 0, "s022-lookup-by-job-id");
        CHECK(lea_idem_lookup_by_job(&tj2, "req-job-1") == ej2,
              "s022-lookup-by-request-id");
        CHECK(lea_idem_lookup_by_job(&tj2, "job-nope") == NULL,
              "s022-lookup-by-job-missing");
        CHECK(lea_idem_lookup_by_job(&tj2, "") == NULL, "s022-lookup-by-job-empty");
        /* 旧行（无三字段）仍能加载，字段留空 */
        static lea_idem_t tj3;
        CHECK(lea_idem_load_line(&tj3, "{\"device_id\":\"node-1\",\"account_id\":\"alice\",\"key\":\"k-old\",\"status\":\"SUCCEEDED\",\"dangerous\":0,\"created_at\":1700000000,\"updated_at\":1700000000,\"result\":null}"),
              "s022-old-line-loads");
        lea_idem_entry_t *ej3 = lea_idem_lookup(&tj3, "node-1", "alice", "k-old");
        CHECK(ej3 != NULL && ej3->request_id[0] == '\0' && ej3->job_id[0] == '\0' &&
              ej3->command[0] == '\0', "s022-old-line-fields-empty");
        CHECK(lea_idem_lookup_by_job(&tj3, "job-1") == NULL,
              "s022-old-line-lookup-miss");
    }

    /* ---------- S-021：LEA 本机控制（暂停／危险授权／一键撤销／状态查询） ---------- */
    {
        /* 协议层：LEA_ERR_PAUSED 与 lea.status 命令表项。 */
        CHECK_STR_EQ(LEA_ERR_PAUSED, "QFR_LEA_PAUSED", "s021-err-paused-value");
        CHECK(lea_command_spec("lea.status") != NULL, "s021-cmd-status-known");
        CHECK(lea_command_tier("lea.status") == 0, "s021-cmd-status-tier0");
        CHECK(lea_command_spec("lea.status")->executor == LEA_EXEC_INLINE,
              "s021-cmd-status-inline");
        {
            lea_envelope_t senv;
            memset(&senv, 0, sizeof(senv));
            snprintf(senv.command, sizeof(senv.command), "%s", "lea.status");
            CHECK(!lea_command_is_cancellable(&senv), "s021-cmd-status-not-cancellable");
        }
        /* 临时状态目录（与真实 %ProgramData% 隔离）。 */
        char ldir[256];
        snprintf(ldir, sizeof(ldir), "/tmp/lea-local-test-%ld", (long)getpid());
        mkdir(ldir, 0700);
        /* 暂停开关。 */
        CHECK(!lea_local_is_paused(ldir), "s021-pause-default-off");
        CHECK(lea_local_set_paused(ldir, 1), "s021-pause-set-ok");
        CHECK(lea_local_is_paused(ldir), "s021-pause-on");
        CHECK(lea_local_set_paused(ldir, 0), "s021-pause-clear-ok");
        CHECK(!lea_local_is_paused(ldir), "s021-pause-off");
        CHECK(lea_local_set_paused(ldir, 0), "s021-pause-clear-idempotent");
        /* 危险授权开关。 */
        CHECK(!lea_local_has_dangerous_consent(ldir), "s021-consent-default-off");
        CHECK(lea_local_set_dangerous_consent(ldir, 1), "s021-consent-set-ok");
        CHECK(lea_local_has_dangerous_consent(ldir), "s021-consent-on");
        CHECK(lea_local_set_dangerous_consent(ldir, 0), "s021-consent-clear-ok");
        CHECK(!lea_local_has_dangerous_consent(ldir), "s021-consent-off");
        /* 覆盖写（A9：统一走 lea_file_write_atomic，同卷替换用
         * MoveFileExA REPLACE_EXISTING／rename 原子覆盖，不再先删旧
         * 文件再改名；Linux 下 rename 原生覆盖，Windows 下替换语义
         * 由 MoveFileExA 保证）。 */
        CHECK(lea_local_set_dangerous_consent(ldir, 1) &&
              lea_local_set_dangerous_consent(ldir, 0) &&
              lea_local_set_dangerous_consent(ldir, 1) &&
              lea_local_has_dangerous_consent(ldir), "s021-consent-overwrite");
        CHECK(lea_local_set_dangerous_consent(ldir, 0), "s021-consent-overwrite-back");
        /* 一键撤销开关。 */
        CHECK(!lea_local_has_revoke_all(ldir), "s021-revoke-default-off");
        CHECK(lea_local_set_revoke_all(ldir, 1), "s021-revoke-set-ok");
        CHECK(lea_local_has_revoke_all(ldir), "s021-revoke-on");
        CHECK(lea_local_clear_revoke_all(ldir), "s021-revoke-clear-ok");
        CHECK(!lea_local_has_revoke_all(ldir), "s021-revoke-off");
        /* 状态 JSON 编解码往返（含转义）与缺失字段默认。 */
        {
            lea_local_status_t a, b;
            char js[2048];
            lea_local_status_init(&a);
            a.paused = 1;
            a.dangerous_consented = 1;
            a.dangerous_consented_at = 1700000001LL;
            a.revoked_all = 0;
            snprintf(a.account_id, sizeof(a.account_id), "%s", "alice\"q\\test\n");
            snprintf(a.device_id, sizeof(a.device_id), "%s", "node-1");
            snprintf(a.last_command, sizeof(a.last_command), "%s", "ui.click");
            snprintf(a.last_result, sizeof(a.last_result), "%s", "ok");
            a.last_command_at = 1700000002LL;
            a.binding_epoch = 8;
            CHECK(lea_local_status_to_json(&a, js, sizeof(js)), "s021-status-to-json");
            CHECK(lea_local_status_from_json(js, &b), "s021-status-from-json");
            CHECK(b.paused == 1 && b.dangerous_consented == 1 &&
                  b.dangerous_consented_at == 1700000001LL &&
                  strcmp(b.account_id, "alice\"q\\test\n") == 0 &&
                  strcmp(b.device_id, "node-1") == 0 &&
                  strcmp(b.last_command, "ui.click") == 0 &&
                  strcmp(b.last_result, "ok") == 0 &&
                  b.last_command_at == 1700000002LL && b.binding_epoch == 8, "s021-status-roundtrip");
            /* 缺失字段留默认。 */
            lea_local_status_t d;
            CHECK(lea_local_status_from_json("{}", &d), "s021-status-empty-json-ok");
            CHECK(d.paused == 0 && d.dangerous_consented == 0 &&
                  d.account_id[0] == '\0' && d.last_command_at == 0,
                  "s021-status-missing-fields-default");
            /* 脏数据拒绝。 */
            lea_local_status_t e;
            CHECK(!lea_local_status_from_json("not json", &e), "s021-status-bad-json-rejected");
            CHECK(!lea_local_status_from_json("", &e), "s021-status-empty-rejected");
            /* 部分字段缺失：其余字段仍解析。 */
            lea_local_status_t f;
            CHECK(lea_local_status_from_json("{\"paused\":true,\"account_id\":\"bob\"}", &f) &&
                  f.paused == 1 && strcmp(f.account_id, "bob") == 0 &&
                  f.dangerous_consented == 0, "s021-status-partial-fields");
        }
        /* 快照：缺失目录即默认态（查询永远有答案）；无 base 即失败。 */
        {
            lea_local_status_t st;
            char nodir[300];
            snprintf(nodir, sizeof(nodir), "%s/no-such-dir", ldir);
            CHECK(lea_local_status_snapshot(nodir, &st) &&
                  st.paused == 0 && st.account_id[0] == '\0',
                  "s021-snapshot-missing-dir-defaults");
            unsetenv("LEA_LOCAL_DIR");
            CHECK(!lea_local_status_snapshot(NULL, &st), "s021-snapshot-no-base-fails");
            CHECK(!lea_local_is_paused(NULL), "s021-pause-no-base-false");
            /* 写操作建目录（CLI 可能先于服务运行，目录尚不存在）。 */
            {
                char newdir[300];
                snprintf(newdir, sizeof(newdir), "%s/new-sub", ldir);
                CHECK(lea_local_set_paused(newdir, 1) && lea_local_is_paused(newdir),
                      "s021-pause-creates-dir");
                CHECK(lea_local_set_paused(newdir, 0) && !lea_local_is_paused(newdir),
                      "s021-pause-clears-new-dir");
                rmdir(newdir);
            }
        }
        /* 刷新：写最近命令并保留绑定字段；写盘＋快照往返。 */
        {
            lea_local_status_t w;
            lea_local_status_init(&w);
            snprintf(w.account_id, sizeof(w.account_id), "%s", "alice");
            snprintf(w.device_id, sizeof(w.device_id), "%s", "node-1");
            CHECK(lea_local_write_status(ldir, &w), "s021-write-status-ok");
            CHECK(lea_local_refresh_status(ldir, "file.read", "ok", 1700000003LL),
                  "s021-refresh-ok");
            /* 覆盖写：第二次刷新须覆盖第一次的最近命令。 */
            CHECK(lea_local_refresh_status(ldir, "ui.click", "ok", 1700000004LL),
                  "s021-refresh-overwrite-ok");
            lea_local_status_t st;
            CHECK(lea_local_status_snapshot(ldir, &st) &&
                  strcmp(st.account_id, "alice") == 0 &&
                  strcmp(st.device_id, "node-1") == 0 &&
                  strcmp(st.last_command, "ui.click") == 0 &&
                  strcmp(st.last_result, "ok") == 0 &&
                  st.last_command_at == 1700000004LL, "s021-refresh-preserves-binding");
        }
        /* CLI：用法错／--status 正常／5 个改状态子命令明确拒绝且不改状态
         * （v6 裁决 2026-11-17：正式版只保留 --status 只读查询）。 */
        {
            char *noargs[] = { (char *)"QFRLEA.exe" };
            CHECK(lea_local_cli(1, noargs, ldir) == 2, "s021-cli-no-subcommand-usage");
            char *badargs[] = { (char *)"QFRLEA.exe", (char *)"--nope" };
            CHECK(lea_local_cli(2, badargs, ldir) == 2, "s021-cli-unknown-usage");
            char *stargs[] = { (char *)"QFRLEA.exe", (char *)"--status" };
            CHECK(lea_local_cli(2, stargs, ldir) == 0, "s021-cli-status-ok");
            /* 先把三项标记置成非默认态，再逐个调 5 个禁用命令：拒绝后三项
             * 必须原样不动（拒绝发生在任何写操作之前；测试目录可写，等价
             * 于管理员权限下调用也会被拒绝——拒绝本身不查权限）。 */
            CHECK(lea_local_set_paused(ldir, 1) &&
                  lea_local_set_dangerous_consent(ldir, 1) &&
                  lea_local_set_revoke_all(ldir, 1),
                  "s021-cli-disabled-setup");
            const char *disabled[] = { "--pause", "--resume", "--revoke-all-keys",
                                       "--authorize-dangerous",
                                       "--revoke-dangerous-consent" };
            for (int i = 0; i < 5; i++) {
                char cap[512];
                char cname[64];
                /* 注意：begin 必须在断言之前调用，但它的 CHECK 只能在恢复
                 * stdout 之后打印——否则 PASS 行会被吞进抓取文件。 */
                int cap_begin_ok = cli_capture_begin();
                char *dargs[] = { (char *)"QFRLEA.exe", (char *)disabled[i] };
                int rc = lea_local_cli(2, dargs, ldir);
                int cap_end_ok = cli_capture_end(cap, sizeof(cap));
                CHECK(cap_begin_ok, "s021-cli-disabled-capture-begin");
                CHECK(cap_end_ok, "s021-cli-disabled-capture-end");
                snprintf(cname, sizeof(cname), "s021-cli-disabled-rc-%s", disabled[i]);
                CHECK(rc == 2, cname);
                snprintf(cname, sizeof(cname), "s021-cli-disabled-error-%s", disabled[i]);
                CHECK(strstr(cap, "unsupported-command") != NULL, cname);
                snprintf(cname, sizeof(cname), "s021-cli-disabled-unchanged-%s", disabled[i]);
                CHECK(lea_local_is_paused(ldir) &&
                      lea_local_has_dangerous_consent(ldir) &&
                      lea_local_has_revoke_all(ldir),
                      cname);
            }
            /* 恢复默认态，--status 仍正常。 */
            CHECK(lea_local_set_paused(ldir, 0) &&
                  lea_local_set_dangerous_consent(ldir, 0) &&
                  lea_local_clear_revoke_all(ldir),
                  "s021-cli-disabled-teardown");
            CHECK(lea_local_cli(2, stargs, ldir) == 0, "s021-cli-status-after-disabled");
            /* CLI 进程绑定为空时不覆盖文件里已有绑定字段。 */
            lea_local_status_t st;
            CHECK(lea_local_status_snapshot(ldir, &st) &&
                  strcmp(st.account_id, "alice") == 0 &&
                  strcmp(st.device_id, "node-1") == 0,
                  "s021-cli-preserves-binding-fields");
        }
        /* 清理临时目录。 */
        {
            char f[300];
            const char *names[] = { "lea-paused", "dangerous-consent.json",
                                    "revoke-all.json", "lea-status.json",
                                    "lea-status.json.tmp", NULL };
            for (int i = 0; names[i]; i++) {
                snprintf(f, sizeof(f), "%s/%s", ldir, names[i]);
                remove(f);
            }
            rmdir(ldir);
        }
    }

    /* ---------- batch1-fix3：file.write 原子写（GPT P0） ----------
     * 与 QFRLEA.c file.write 分支共用同一份 lea_file_write_atomic。
     * 正向：新建／覆盖／空写均成功；负向三场景均须返回失败、原文件
     * 完好、无临时文件残留。修前旧逻辑（fopen "wb"＋不检查
     * fwrite／fclose）在三场景下返回成功并截断原文件，复现见
     * test_file_write_neg_repro.c（OLD 列）。 */
    {
        char dir[] = "/tmp/lea-fw-test-XXXXXX";
        CHECK(mkdtemp(dir) != NULL, "b1fw-mkdtemp");
        if (dir[0]) {
            char target[512], tmp[600], orig[64];
            snprintf(target, sizeof(target), "%s/target.txt", dir);
            snprintf(tmp, sizeof(tmp), "%s.tmp.%lu", target, (unsigned long)getpid());
            snprintf(orig, sizeof(orig), "%s", "ORIGINAL-DATA-12345");
            /* 正向 1：新建写成功。 */
            {
                char detail[64] = { 0 };
                const unsigned char hello[] = "hello";
                int rc = lea_file_write_atomic(target, hello, 5, detail, sizeof(detail));
                FILE *f = fopen(target, "rb");
                char buf[16] = { 0 };
                size_t n = f ? fread(buf, 1, sizeof(buf) - 1, f) : 0;
                if (f) fclose(f);
                CHECK(rc == 1 && n == 5 && memcmp(buf, "hello", 5) == 0 &&
                      access(tmp, F_OK) != 0, "b1fw-write-new-ok");
            }
            /* 正向 2：覆盖已存在文件成功，内容被整体替换。 */
            {
                char detail[64] = { 0 };
                const unsigned char v2[] = "second-version";
                int rc = lea_file_write_atomic(target, v2, 14, detail, sizeof(detail));
                FILE *f = fopen(target, "rb");
                char buf[32] = { 0 };
                size_t n = f ? fread(buf, 1, sizeof(buf) - 1, f) : 0;
                if (f) fclose(f);
                CHECK(rc == 1 && n == 14 && memcmp(buf, "second-version", 14) == 0 &&
                      access(tmp, F_OK) != 0, "b1fw-overwrite-ok");
            }
            /* 正向 3：空写成功，目标变为空文件。 */
            {
                char detail[64] = { 0 };
                int rc = lea_file_write_atomic(target, (const unsigned char *)"", 0,
                                               detail, sizeof(detail));
                FILE *f = fopen(target, "rb");
                int empty = 0;
                if (f) { empty = (fgetc(f) == EOF); fclose(f); }
                CHECK(rc == 1 && empty, "b1fw-empty-write-ok");
            }
            /* 负向 1：磁盘写满——临时文件符号链接到 /dev/full（写即 ENOSPC）。
             * 旧逻辑：fwrite 返回 0 不检查，fclose 失败不检查，仍报 size 成功，
             * 且 "wb" 已截断原文件。 */
            {
                FILE *f = fopen(target, "wb");
                if (f) { fwrite(orig, 1, strlen(orig), f); fclose(f); }
                CHECK(symlink("/dev/full", tmp) == 0, "b1fw-full-setup-symlink");
                char detail[64] = { 0 };
                unsigned char big[4096];
                memset(big, 'A', sizeof(big));
                int rc = lea_file_write_atomic(target, big, sizeof(big),
                                               detail, sizeof(detail));
                FILE *rf = fopen(target, "rb");
                char buf[64] = { 0 };
                size_t n = rf ? fread(buf, 1, sizeof(buf) - 1, rf) : 0;
                if (rf) fclose(rf);
                /* 注意：stdio 带缓冲，写满可能在 fwrite 段报
                 * file-write-failed，也可能在 fflush 段报
                 * file-flush-failed，两者都是“写失败”的正确报告，
                 * 关键断言是 rc==0、原文件完好、无 tmp 残留。 */
                CHECK(rc == 0 &&
                      (strcmp(detail, "file-write-failed") == 0 ||
                       strcmp(detail, "file-flush-failed") == 0) &&
                      n == strlen(orig) && memcmp(buf, orig, n) == 0 &&
                      access(tmp, F_OK) != 0, "b1fw-disk-full-fails-orig-intact");
                remove(tmp); /* 容错：helper 失败时已删 symlink，残留则清掉 */
            }
            /* 负向 2：权限不足——只读目录（0555）内写文件。
             * 沙箱以 root 跑单测，root 会绕过权限位，故在 fork 子进程
             * 里 setuid 到 nobody(65534) 后再调写路径，拿到真正的 EACCES。 */
            {
                char rodir[512], rotarget[528];
                snprintf(rodir, sizeof(rodir), "%s/ro", dir);
                snprintf(rotarget, sizeof(rotarget), "%s/secret.txt", rodir);
                mkdir(rodir, 0755);
                FILE *f = fopen(rotarget, "wb");
                if (f) { fwrite(orig, 1, strlen(orig), f); fclose(f); }
                chmod(rodir, 0555);
                int pfd[2];
                int pres = pipe(pfd);
                pid_t pid = pres == 0 ? fork() : -1;
                if (pid == 0) {
                    /* 子进程：降权后写，写完把 "rc|detail" 回传管道。 */
                    close(pfd[0]);
                    char out[96];
                    /* Unprivileged CI already observes the read-only mode bits. */
                    if (geteuid() == 0 && (setgid(65534) != 0 || setuid(65534) != 0)) {
                        snprintf(out, sizeof(out), "SETUID-FAIL|");
                    } else {
                        char detail[64] = { 0 };
                        unsigned char data[] = "new-content";
                        int rc = lea_file_write_atomic(rotarget, data, 11,
                                                       detail, sizeof(detail));
                        snprintf(out, sizeof(out), "%d|%s", rc, detail);
                    }
                    size_t wlen = strlen(out);
                    size_t off = 0;
                    while (off < wlen) {
                        ssize_t w = write(pfd[1], out + off, wlen - off);
                        if (w <= 0) break;
                        off += (size_t)w;
                    }
                    close(pfd[1]);
                    _exit(0);
                }
                int ok2 = 0;
                if (pid > 0) {
                    close(pfd[1]);
                    char res[96] = { 0 };
                    ssize_t got = 0, total = 0;
                    while ((got = read(pfd[0], res + total,
                                       sizeof(res) - 1 - (size_t)total)) > 0)
                        total += got;
                    close(pfd[0]);
                    int status = 0;
                    waitpid(pid, &status, 0);
                    res[total] = '\0';
                    ok2 = (strcmp(res, "0|file-open-failed") == 0 &&
                           WIFEXITED(status) && WEXITSTATUS(status) == 0);
                }
                FILE *rf = fopen(rotarget, "rb");
                char buf[64] = { 0 };
                size_t n = rf ? fread(buf, 1, sizeof(buf) - 1, rf) : 0;
                if (rf) fclose(rf);
                CHECK(ok2 && n == strlen(orig) && memcmp(buf, orig, n) == 0,
                      "b1fw-permission-denied-fails-orig-intact");
                chmod(rodir, 0755);
                remove(rotarget);
                rmdir(rodir);
            }
            /* 负向 3：部分写入——RLIMIT_FSIZE=4096 下写 8192 字节，
             * 前 4096 字节落盘后写满 EFBIG，须报失败且原文件完好。
             * 忽略 SIGXFSZ（默认会杀进程），测完立即恢复限额与信号。 */
            {
                FILE *f = fopen(target, "wb");
                if (f) { fwrite(orig, 1, strlen(orig), f); fclose(f); }
                struct rlimit oldrl, newrl;
                getrlimit(RLIMIT_FSIZE, &oldrl);
                newrl.rlim_cur = 4096;
                newrl.rlim_max = oldrl.rlim_max;
                void (*oldhandler)(int) = signal(SIGXFSZ, SIG_IGN);
                int lim_ok = (setrlimit(RLIMIT_FSIZE, &newrl) == 0);
                char detail[64] = { 0 };
                unsigned char big[8192];
                memset(big, 'B', sizeof(big));
                int rc = lea_file_write_atomic(target, big, sizeof(big),
                                               detail, sizeof(detail));
                setrlimit(RLIMIT_FSIZE, &oldrl);
                signal(SIGXFSZ, oldhandler);
                FILE *rf = fopen(target, "rb");
                char buf[64] = { 0 };
                size_t n = rf ? fread(buf, 1, sizeof(buf) - 1, rf) : 0;
                if (rf) fclose(rf);
                CHECK(lim_ok && rc == 0 &&
                      (strcmp(detail, "file-write-failed") == 0 ||
                       strcmp(detail, "file-flush-failed") == 0 ||
                       strcmp(detail, "file-close-failed") == 0) &&
                      n == strlen(orig) && memcmp(buf, orig, n) == 0 &&
                      access(tmp, F_OK) != 0, "b1fw-partial-write-fails-orig-intact");
            }
            remove(target);
            rmdir(dir);
        }
    }

    /* ---------- A9：数据完整性修复（GPT P0） ----------
     * 两处必修：① binding.dat 写 DPAPI 密文（QFRLEA.c
     * binding_persist_locked）与 ② lea_local.c atomic_write
     * （本机状态文件）统一走 lea_file_write_atomic；③ idem 快照
     * 替换走具替换语义的 lea_file_replace，不再先删旧文件再改名。
     * 本组验收 GPT 点名的失败场景（磁盘满／替换失败／权限不足），
     * 断言一律：返回失败、旧文件完好、无临时文件残留。binding.dat
     * 本体是 DPAPI 密文，沙箱无 DPAPI，用同一份
     * lea_file_write_atomic 覆盖写路径等价验证（QFRLEA.c 与本组
     * 共用实现；真机 DPAPI 端到端待腾讯机补验）。进程中断场景：
     * 写中被杀只留 tmp 或旧文件（替换是单步原子操作），与替换失
     * 败同构，本组第 2 项覆盖其结果态。 */
    {
        char dir[] = "/tmp/lea-a9-test-XXXXXX";
        CHECK(mkdtemp(dir) != NULL, "a9-mkdtemp");
        if (dir[0]) {
            /* 1. 磁盘满：lea-paused 的 tmp 符号链接到 /dev/full，
             * set_paused 须报失败、旧标记完好、无 tmp 残留。 */
            {
                char ldir[512], target[528], tmp[600];
                snprintf(ldir, sizeof(ldir), "%s/state", dir);
                mkdir(ldir, 0700);
                snprintf(target, sizeof(target), "%s/lea-paused", ldir);
                snprintf(tmp, sizeof(tmp), "%s.tmp.%lu", target,
                         (unsigned long)getpid());
                CHECK(lea_local_set_paused(ldir, 1) &&
                      lea_local_is_paused(ldir), "a9-full-setup-paused");
                CHECK(symlink("/dev/full", tmp) == 0, "a9-full-setup-symlink");
                int rc = lea_local_set_paused(ldir, 1);
                int still = lea_local_is_paused(ldir);
                int no_tmp = (access(tmp, F_OK) != 0);
                CHECK(rc == 0 && still && no_tmp,
                      "a9-disk-full-setter-fails-orig-intact");
                remove(tmp); /* 容错：失败时 helper 已删 symlink，残留则清掉 */
                CHECK(lea_local_set_paused(ldir, 0) && !lea_local_is_paused(ldir),
                      "a9-full-teardown");
            }
            /* 2. 替换失败：目标是已存在目录，写 tmp 成功、替换失败，
             * 须报失败、目录原样、无 tmp 残留。 */
            {
                char target[512], tmp[600], sub[528];
                snprintf(sub, sizeof(sub), "%s/adir", dir);
                mkdir(sub, 0755);
                snprintf(target, sizeof(target), "%s/adir", dir);
                snprintf(tmp, sizeof(tmp), "%s.tmp.%lu", target,
                         (unsigned long)getpid());
                char detail[64] = { 0 };
                const unsigned char data[] = "new-content";
                int rc = lea_file_write_atomic(target, data, 11,
                                               detail, sizeof(detail));
                struct stat st;
                int dir_intact = (stat(target, &st) == 0 && S_ISDIR(st.st_mode));
                CHECK(rc == 0 && strcmp(detail, "file-replace-failed") == 0 &&
                      dir_intact && access(tmp, F_OK) != 0,
                      "a9-replace-failed-dir-intact");
                rmdir(sub);
            }
            /* 3. 权限不足：fork 子进程 setuid nobody 后调 setter，
             * 0555 只读目录内写标记须报失败。 */
            {
                char ldir[512], rodir[528];
                snprintf(ldir, sizeof(ldir), "%s/perm", dir);
                mkdir(ldir, 0755);
                snprintf(rodir, sizeof(rodir), "%s/ro", ldir);
                mkdir(rodir, 0755);
                chmod(rodir, 0555);
                int pfd[2];
                int rc = -9;
                if (pipe(pfd) == 0) {
                    pid_t pid = fork();
                    if (pid == 0) {
                        close(pfd[0]);
                        char out[16];
                        /* Unprivileged CI already observes the read-only mode bits. */
                    if (geteuid() == 0 && (setgid(65534) != 0 || setuid(65534) != 0)) {
                            snprintf(out, sizeof(out), "SETUID-FAIL");
                        } else {
                            int r = lea_local_set_paused(rodir, 1);
                            snprintf(out, sizeof(out), "%d", r);
                        }
                        size_t off = 0, wlen = strlen(out);
                        while (off < wlen) {
                            ssize_t w = write(pfd[1], out + off, wlen - off);
                            if (w <= 0) break;
                            off += (size_t)w;
                        }
                        close(pfd[1]);
                        _exit(0);
                    }
                    if (pid > 0) {
                        close(pfd[1]);
                        char res[16] = { 0 };
                        ssize_t got, total = 0;
                        while ((got = read(pfd[0], res + total,
                                           sizeof(res) - 1 - (size_t)total)) > 0)
                            total += got;
                        close(pfd[0]);
                        int status = 0;
                        waitpid(pid, &status, 0);
                        res[total] = '\0';
                        rc = atoi(res);
                    }
                }
                char marker[600];
                snprintf(marker, sizeof(marker), "%s/lea-paused", rodir);
                CHECK(rc == 0 && access(marker, F_OK) != 0,
                      "a9-permission-setter-fails-no-marker");
                chmod(rodir, 0755);
                rmdir(rodir);
                rmdir(ldir);
            }
            /* 4. 撤销标记 epoch 往返：set_at 写 grant_epoch／expires_at，
             * get 读回；覆盖写更新；旧格式标记（无两字段）读回 0。 */
            {
                char ldir[512];
                snprintf(ldir, sizeof(ldir), "%s/rev", dir);
                mkdir(ldir, 0700);
                long long g = -1, e = -1;
                CHECK(lea_local_set_revoke_all_at(ldir, 1, 7, 1700000999LL) &&
                      lea_local_has_revoke_all(ldir) &&
                      lea_local_get_revoke_all(ldir, &g, &e) &&
                      g == 7 && e == 1700000999LL,
                      "a9-revoke-marker-epoch-roundtrip");
                CHECK(lea_local_set_revoke_all_at(ldir, 1, 9, 1700002000LL) &&
                      lea_local_get_revoke_all(ldir, &g, &e) &&
                      g == 9 && e == 1700002000LL,
                      "a9-revoke-marker-epoch-overwrite");
                CHECK(lea_local_clear_revoke_all(ldir) &&
                      !lea_local_has_revoke_all(ldir) &&
                      !lea_local_get_revoke_all(ldir, &g, &e),
                      "a9-revoke-marker-clear");
                /* 旧格式标记：只有 revoked／at，get 须回 0／0 而不是失败。 */
                {
                    char path[600];
                    snprintf(path, sizeof(path), "%s/revoke-all.json", ldir);
                    FILE *f = fopen(path, "wb");
                    if (f) { fputs("{\"revoked\":true,\"at\":123}", f); fclose(f); }
                    CHECK(lea_local_has_revoke_all(ldir) &&
                          lea_local_get_revoke_all(ldir, &g, &e) &&
                          g == 0 && e == 0,
                          "a9-revoke-marker-legacy-format");
                    CHECK(lea_local_clear_revoke_all(ldir),
                          "a9-revoke-marker-legacy-teardown");
                }
                rmdir(ldir);
            }
            /* 5. 状态快照覆盖写往返（新原子写路径）：两次写不同内容，
             * 第二次须整体替换第一次，无残留 tmp。 */
            {
                char ldir[512];
                snprintf(ldir, sizeof(ldir), "%s/st", dir);
                mkdir(ldir, 0700);
                lea_local_status_t w;
                lea_local_status_init(&w);
                snprintf(w.account_id, sizeof(w.account_id), "%s", "alice");
                CHECK(lea_local_write_status(ldir, &w), "a9-status-write-1");
                snprintf(w.account_id, sizeof(w.account_id), "%s", "bob");
                CHECK(lea_local_write_status(ldir, &w), "a9-status-write-2");
                lea_local_status_t st;
                CHECK(lea_local_status_snapshot(ldir, &st) &&
                      strcmp(st.account_id, "bob") == 0,
                      "a9-status-overwrite-replaces");
                rmdir(ldir);
            }
            rmdir(dir);
        }
    }

    /* ---- A7（2026-11-18，GPT 裁决）：管道五命令关闭＋信封内联＋审计耐久 ----
     * 测的是纯函数层（命令表／内部命令判定／恢复判定／审计落盘）；
     * QFRLEA.c 的管道拒绝分发与 handle_lea_control_command 是 Windows
     * 服务进程逻辑，沙箱单测覆盖不了，须腾讯真机／Wine 补验（见报告）。
     * 恢复判定是 OR 语义（grant_epoch 更大或 expires_at 更晚即允许）：
     * 两维都更旧才拒绝；主门是信封 admit——旧票据在 admit 即被拒，
     * 到不了恢复判定，这里只测判定本身。 */
    {
        /* 命令表：五命令已知、tier 0、内联、不可取消。 */
        const lea_command_spec_t *sp;
        sp = lea_command_spec("lea.pause");
        CHECK(sp && sp->executor == LEA_EXEC_INLINE && sp->tier == 0,
              "a7-spec-pause-inline-tier0");
        sp = lea_command_spec("lea.resume");
        CHECK(sp && sp->executor == LEA_EXEC_INLINE && sp->tier == 0,
              "a7-spec-resume-inline-tier0");
        sp = lea_command_spec("lea.revoke-all-keys");
        CHECK(sp && sp->executor == LEA_EXEC_INLINE && sp->tier == 0,
              "a7-spec-revoke-all-inline-tier0");
        sp = lea_command_spec("lea.authorize-dangerous");
        CHECK(sp && sp->executor == LEA_EXEC_INLINE && sp->tier == 0,
              "a7-spec-authz-dangerous-inline-tier0");
        sp = lea_command_spec("lea.revoke-dangerous-consent");
        CHECK(sp && sp->executor == LEA_EXEC_INLINE && sp->tier == 0,
              "a7-spec-revoke-consent-inline-tier0");
        /* 两项提权／全站破坏操作须标 dangerous＋危险 scope，否则普通
         * 票据（只有 muse.execute）就能给自己授危险权／一键撤销全部 Key。 */
        sp = lea_command_spec("lea.authorize-dangerous");
        CHECK(sp && sp->dangerous == 1 && sp->required_scope &&
              strcmp(sp->required_scope, "muse.execute.dangerous") == 0,
              "a7-spec-authz-dangerous-scope");
        sp = lea_command_spec("lea.revoke-all-keys");
        CHECK(sp && sp->dangerous == 1 && sp->required_scope &&
              strcmp(sp->required_scope, "muse.execute.dangerous") == 0,
              "a7-spec-revoke-all-dangerous-scope");
        /* fail-safe 方向三项不新增权限，不标 dangerous。 */
        sp = lea_command_spec("lea.pause");
        CHECK(sp && sp->dangerous == 0 && sp->required_scope == NULL,
              "a7-spec-pause-not-dangerous");
        sp = lea_command_spec("lea.resume");
        CHECK(sp && sp->dangerous == 0 && sp->required_scope == NULL,
              "a7-spec-resume-not-dangerous");
        sp = lea_command_spec("lea.revoke-dangerous-consent");
        CHECK(sp && sp->dangerous == 0 && sp->required_scope == NULL,
              "a7-spec-revoke-consent-not-dangerous");
        /* 未知命令 fail-closed。 */
        CHECK(lea_command_spec("lea.bogus") == NULL &&
              lea_command_tier("lea.bogus") == -1,
              "a7-spec-unknown-fail-closed");
        /* 内联命令不进队列，不可取消。 */
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "lea.pause", .params_raw = "{}" }),
              "a7-cancellable-pause-no");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "lea.revoke-all-keys", .params_raw = "{}" }),
              "a7-cancellable-revoke-all-no");
        CHECK(!lea_command_is_cancellable(&(lea_envelope_t){ .command = "lea.authorize-dangerous", .params_raw = "{}" }),
              "a7-cancellable-authz-no");
        /* 管道拒绝判定：五真，其余假。 */
        CHECK(lea_internal_state_command("lea.pause"), "a7-internal-pause");
        CHECK(lea_internal_state_command("lea.resume"), "a7-internal-resume");
        CHECK(lea_internal_state_command("lea.revoke-all-keys"), "a7-internal-revoke-all");
        CHECK(lea_internal_state_command("lea.authorize-dangerous"), "a7-internal-authz");
        CHECK(lea_internal_state_command("lea.revoke-dangerous-consent"), "a7-internal-revoke-consent");
        CHECK(!lea_internal_state_command("lea.status"), "a7-internal-status-false");
        CHECK(!lea_internal_state_command("sys.info"), "a7-internal-sys-info-false");
        CHECK(!lea_internal_state_command("lea.bogus"), "a7-internal-unknown-false");
        CHECK(!lea_internal_state_command(NULL), "a7-internal-null-false");
        /* 恢复判定（OR 语义；参数：标记 grant／标记 expiry／票据 grant／票据 expiry）。 */
        CHECK(lea_revoke_recovery_allowed(10, 1000, 11, 1000),
              "a7-recovery-newer-grant");
        CHECK(lea_revoke_recovery_allowed(10, 1000, 10, 2000),
              "a7-recovery-newer-expiry");
        CHECK(!lea_revoke_recovery_allowed(10, 1000, 10, 1000),
              "a7-recovery-replay-denied");
        CHECK(!lea_revoke_recovery_allowed(10, 1000, 9, 500),
              "a7-recovery-both-older-denied");
        CHECK(lea_revoke_recovery_allowed(10, 1000, 9, 2000),
              "a7-recovery-older-grant-later-expiry");
        CHECK(lea_revoke_recovery_allowed(0, 0, 1, 1000),
              "a7-recovery-legacy-marker");
        CHECK(!lea_revoke_recovery_allowed(0, 0, 0, 0),
              "a7-recovery-zero-ticket-denied");
        /* 审计落盘：成功写＋内容可查；不存在的目录失败；/dev/full 失败
         * （旧实现 fopen 成功即恒回 1，磁盘满也谎报成功——本组即回归）。 */
        {
            char dir[] = "/tmp/lea-a7-audit-XXXXXX";
            CHECK(mkdtemp(dir) != NULL, "a7-audit-mkdtemp");
            lea_audit_event_t ev;
            memset(&ev, 0, sizeof(ev));
            ev.event = "control-attempt";
            ev.command = "lea.pause";
            ev.result = "attempt";
            CHECK(lea_audit_append(dir, "2026-11-18", &ev, "2026-11-18T03:00:00+08:00"),
                  "a7-audit-append-ok");
            char fpath[1024];
            snprintf(fpath, sizeof(fpath), "%s/lea-2026-11-18.jsonl", dir);
            FILE *rf = fopen(fpath, "r");
            CHECK(rf != NULL, "a7-audit-file-exists");
            if (rf) {
                char buf[8192];
                size_t n = fread(buf, 1, sizeof(buf) - 1, rf);
                buf[n] = '\0';
                CHECK(strstr(buf, "lea.pause") != NULL, "a7-audit-line-has-command");
                fclose(rf);
            }
            CHECK(!lea_audit_append("/tmp/lea-a7-no-such-dir-xyz", "2026-11-18", &ev,
                                    "2026-11-18T03:00:00+08:00"),
                  "a7-audit-append-bad-dir-fails");
            char linkpath[1024];
            snprintf(linkpath, sizeof(linkpath), "%s/lea-2026-11-19.jsonl", dir);
            CHECK(symlink("/dev/full", linkpath) == 0, "a7-audit-full-setup-symlink");
            CHECK(!lea_audit_append(dir, "2026-11-19", &ev, "2026-11-19T03:00:00+08:00"),
                  "a7-audit-append-dev-full-fails");
            unlink(linkpath);
            unlink(fpath);
            rmdir(dir);
        }
    }

    /* ---- A7-whitelist（2026-11-18，GPT 问题 2）：显式白名单＋吊销快照签名 ----
     * 白名单 13 个命令全命中；5 个改状态命令、未知命令、近似命令、空／NULL
     * 一律不在表内。吊销快照规范串与签名向量由 tools/gen-wl-vectors.mjs
     * 生成（测试密钥种子 bytes(range(32))，与 A1 登录证明同一把）；
     * 规范串逐字节比对，真签名只在测试公钥构建（[3/5]）上验，
     * 攻击者签名／错设备／错代次／跨协议一律拒绝。 */
    {
        /* 白名单：13 个表内命令（GPT 问题 2 保留清单＋只读／自助绑定／job 查询）。 */
        CHECK(lea_internal_whitelist_command("session.login_changed"), "wl-login-changed");
        CHECK(lea_internal_whitelist_command("session.logout"), "wl-logout");
        CHECK(lea_internal_whitelist_command("binding.confirm"), "wl-confirm");
        CHECK(lea_internal_whitelist_command("keys.sync-revoked"), "wl-sync-revoked");
        CHECK(lea_internal_whitelist_command("lea.key_revoked"), "wl-key-revoked");
        CHECK(lea_internal_whitelist_command("lea.status"), "wl-status");
        CHECK(lea_internal_whitelist_command("selfbind.ush-status"), "wl-selfbind-ush-status");
        CHECK(lea_internal_whitelist_command("selfbind.clear-credential"), "wl-selfbind-clear");
        CHECK(lea_internal_whitelist_command("selfbind.status"), "wl-selfbind-status");
        CHECK(lea_internal_whitelist_command("selfbind.renew"), "wl-selfbind-renew");
        CHECK(lea_internal_whitelist_command("selfbind.deliver-ticket"), "wl-selfbind-ticket");
        CHECK(lea_internal_whitelist_command("job.cancel"), "wl-job-cancel");
        CHECK(lea_internal_whitelist_command("job.query"), "wl-job-query");
        /* 白名单外：5 个改状态命令＋未知命令＋前缀／后缀近似＋空／NULL。 */
        CHECK(!lea_internal_whitelist_command("lea.pause"), "wl-pause-out");
        CHECK(!lea_internal_whitelist_command("lea.resume"), "wl-resume-out");
        CHECK(!lea_internal_whitelist_command("lea.revoke-all-keys"), "wl-revoke-all-out");
        CHECK(!lea_internal_whitelist_command("lea.authorize-dangerous"), "wl-authz-out");
        CHECK(!lea_internal_whitelist_command("lea.revoke-dangerous-consent"), "wl-revoke-consent-out");
        CHECK(!lea_internal_whitelist_command("lea.bogus"), "wl-bogus-out");
        CHECK(!lea_internal_whitelist_command("session.login"), "wl-prefix-out");
        CHECK(!lea_internal_whitelist_command("job.cancel "), "wl-trailing-space-out");
        CHECK(!lea_internal_whitelist_command("lea.key_revoked2"), "wl-suffix-out");
        CHECK(!lea_internal_whitelist_command(""), "wl-empty-out");
        CHECK(!lea_internal_whitelist_command(NULL), "wl-null-out");
        /* 规范串逐字节比对（向量 S1／S2／S3）。 */
        {
            const char *ids1[] = { "k_aaaa1111", "k_bbbb2222", "k_cccc3333" };
            const char *ids2[] = { "k_aaaa1111" };
            char canon[512];
            CHECK(lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                 7, ids1, 3, canon, sizeof(canon)) &&
                  strcmp(canon, "qfr-lea-revoked-sync-v1\ntest-device-001\n7\nf8f601b246325b2691624a7fcadcfe62043475c5b2bd6bb2e46adba53f0c1dc0") == 0,
                  "wl-canon-s1-exact");
            CHECK(lea_revoked_snapshot_canonical("qfr-lea-key-revoked-v1", "test-device-001",
                                                 7, ids2, 1, canon, sizeof(canon)) &&
                  strcmp(canon, "qfr-lea-key-revoked-v1\ntest-device-001\n7\n5c43e22ae7d1f977fc1ae42407e976d27fce02f165c0bda73d1743c20b1f5876") == 0,
                  "wl-canon-s2-exact");
            CHECK(lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                 8, NULL, 0, canon, sizeof(canon)) &&
                  strcmp(canon, "qfr-lea-revoked-sync-v1\ntest-device-001\n8\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") == 0,
                  "wl-canon-s3-empty-exact");
            /* 乱序／重复即拒绝入串（不静默归一化）。 */
            {
                const char *unsorted[] = { "k_bbbb2222", "k_aaaa1111" };
                const char *dup[] = { "k_aaaa1111", "k_aaaa1111" };
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, unsorted, 2, canon, sizeof(canon)),
                      "wl-canon-unsorted-rejected");
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, dup, 2, canon, sizeof(canon)),
                      "wl-canon-duplicate-rejected");
            }
            /* 非法 token（太短／含分隔符）即拒。 */
            {
                const char *short_id[] = { "k_1" };
                const char *bad_char[] = { "k_aaaa!111" };
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, short_id, 1, canon, sizeof(canon)),
                      "wl-canon-short-token-rejected");
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, bad_char, 1, canon, sizeof(canon)),
                      "wl-canon-bad-token-rejected");
            }
            /* 负代次／空设备／NULL 设备／歧义标签即拒。 */
            CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                  -1, ids1, 3, canon, sizeof(canon)),
                  "wl-canon-negative-gen-rejected");
            CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "",
                                                  7, ids1, 3, canon, sizeof(canon)),
                  "wl-canon-empty-device-rejected");
            CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", NULL,
                                                  7, ids1, 3, canon, sizeof(canon)),
                  "wl-canon-null-device-rejected");
            CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync v1", "test-device-001",
                                                  7, ids1, 3, canon, sizeof(canon)),
                  "wl-canon-space-tag-rejected");
            CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1\nx", "test-device-001",
                                                  7, ids1, 3, canon, sizeof(canon)),
                  "wl-canon-newline-tag-rejected");
            /* 超 512 项即拒（不截断）；输出缓冲不足即拒。 */
            {
                const char *ids513[513];
                char small[100];
                int i;
                for (i = 0; i < 513; i++) ids513[i] = "k_aaaa1111";
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, ids513, 513, canon, sizeof(canon)),
                      "wl-canon-over-512-rejected");
                CHECK(!lea_revoked_snapshot_canonical("qfr-lea-revoked-sync-v1", "test-device-001",
                                                      7, ids1, 3, small, sizeof(small)),
                      "wl-canon-small-out-rejected");
            }
        }
        /* 验签：规范串＋签名（S1／S2／S3）＋攻击者／错配／跨协议拒绝。 */
        {
            char reason[128] = { 0 };
            const char *canon_s1 =
                "qfr-lea-revoked-sync-v1\ntest-device-001\n7\nf8f601b246325b2691624a7fcadcfe62043475c5b2bd6bb2e46adba53f0c1dc0";
            const char *canon_s2 =
                "qfr-lea-key-revoked-v1\ntest-device-001\n7\n5c43e22ae7d1f977fc1ae42407e976d27fce02f165c0bda73d1743c20b1f5876";
            const char *canon_s3 =
                "qfr-lea-revoked-sync-v1\ntest-device-001\n8\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
            const char *sig_s1 =
                "T1+q4gN+KlqLUZqdoNKoRQOkgA4V6kOPmgxCQ6BIBMzuFRaFtyzO1HNcDUI74joAYy8eQUEKY2ESTmVOaf9TBw==";
            const char *sig_s2 =
                "M0HTUtgd0Ikdgk69K6pZEt3YKuSCnUDgSxi13wCcYut+aVfP0AepqwkcadFFNODplq2JrGloX0T+nqi5aXX9DQ==";
            const char *sig_s3 =
                "6U6Iezqeiv4ZSFDc9j6bgLDWD6HJuZigPPSo60A8zmh+a7FcpuTGOhBxQXpVEbRBFdLEPAfqwPptAWQFPszPDw==";
            const char *sig_attacker =
                "gctcB/L0m3S9/dZSvTi/Kvu+DcfL8unIN+jasKb75wj9UXW1im448nok1PLUb7UvaRjPEOMhn4V+eIkG+dKbCQ==";
#ifdef LEA_SERVER_PUBKEY_HEX
            CHECK(lea_verify_ticket_signature(sig_s1, canon_s1, reason, sizeof(reason)) &&
                  strcmp(reason, "ok") == 0, "wl-sig-s1-verified");
            CHECK(lea_verify_ticket_signature(sig_s2, canon_s2, reason, sizeof(reason)) &&
                  strcmp(reason, "ok") == 0, "wl-sig-s2-verified");
            CHECK(lea_verify_ticket_signature(sig_s3, canon_s3, reason, sizeof(reason)) &&
                  strcmp(reason, "ok") == 0, "wl-sig-s3-empty-verified");
            /* 攻击者签名（另一把密钥签同一规范串）→ 拒绝。 */
            CHECK(!lea_verify_ticket_signature(sig_attacker, canon_s1, reason, sizeof(reason)) &&
                  strcmp(reason, "bad-signature") == 0, "wl-sig-attacker-rejected");
            /* S1 签名用于 S2 规范串（跨协议：sync 签名不可冒充 kick）→ 拒绝。 */
            CHECK(!lea_verify_ticket_signature(sig_s1, canon_s2, reason, sizeof(reason)) &&
                  strcmp(reason, "bad-signature") == 0, "wl-sig-cross-protocol-rejected");
            /* S1 签名用于代次被改的规范串（重放旧代次＋新列表的变体）→ 拒绝。 */
            CHECK(!lea_verify_ticket_signature(sig_s1,
                  "qfr-lea-revoked-sync-v1\ntest-device-001\n8\nf8f601b246325b2691624a7fcadcfe62043475c5b2bd6bb2e46adba53f0c1dc0",
                  reason, sizeof(reason)) &&
                  strcmp(reason, "bad-signature") == 0, "wl-sig-gen-tampered-rejected");
            /* S1 签名用于设备被改的规范串 → 拒绝。 */
            CHECK(!lea_verify_ticket_signature(sig_s1,
                  "qfr-lea-revoked-sync-v1\nother-device\n7\nf8f601b246325b2691624a7fcadcfe62043475c5b2bd6bb2e46adba53f0c1dc0",
                  reason, sizeof(reason)) &&
                  strcmp(reason, "bad-signature") == 0, "wl-sig-device-tampered-rejected");
#endif
#ifdef LEA_TEST_UNSIGNED
            CHECK(lea_verify_ticket_signature("TEST-UNSIGNED", canon_s1, reason, sizeof(reason)) &&
                  strcmp(reason, "test-only-unsigned-accepted") == 0, "wl-sig-test-unsigned");
#endif
#if !defined(LEA_SERVER_PUBKEY_HEX) && !defined(LEA_TEST_UNSIGNED)
            /* 严格构建无公钥：真签名亦不可验（unverifiable）。 */
            CHECK(!lea_verify_ticket_signature(sig_s1, canon_s1, reason, sizeof(reason)) &&
                  strcmp(reason, "ed25519-pubkey-not-configured") == 0, "wl-sig-no-pubkey-unverifiable");
#endif
        }
    }

    /* ---- batch1-fix2：app.close 全量核对（负向测试：复现原误杀缺陷） ----
     * 原问题：旧 app.close 只按进程名 QFRemote.exe 就 TerminateProcess，
     * 同名但不同会话／不同用户／不同路径的进程都会被误杀。本组用不匹配的
     * Session ID、用户 SID、路径去调核对逻辑，断言一律拒绝；只有四元组
     * 全对才放行。沙箱无真 Windows 进程，故只测纯核对逻辑；真机上
     * “同会话另一用户实例不被杀／本会话实例可优雅退出”待真机补验。 */
    {
        lea_appclose_authorized_t auth;
        lea_appclose_candidate_t cand;
        char reason[64];
        memset(&auth, 0, sizeof(auth));
        auth.session_id = 1;
        snprintf(auth.user_sid, sizeof(auth.user_sid), "%s",
                 "S-1-5-21-111-222-333-1001");
        snprintf(auth.image_path, sizeof(auth.image_path), "%s",
                 "C:\\Users\\Alice\\AppData\\Local\\Programs\\QFRemote\\QFRemote.exe");
        auth.pid = 0;
        auth.create_time = 0;
        memset(&cand, 0, sizeof(cand));
        cand.pid = 1234;
        cand.session_id = 1;
        cand.create_time = 132000000000000000ULL;
        snprintf(cand.user_sid, sizeof(cand.user_sid), "%s",
                 "S-1-5-21-111-222-333-1001");
        snprintf(cand.image_path, sizeof(cand.image_path), "%s",
                 "C:\\Users\\Alice\\AppData\\Local\\Programs\\QFRemote\\QFRemote.exe");
        /* 基线：四元组全对 → 放行。 */
        CHECK(lea_appclose_target_allowed(&cand, &auth, reason, sizeof(reason)) &&
              strcmp(reason, "ok") == 0, "appclose-match-allowed");
        /* 负向 1：同名、但另一会话（另一登录用户在会话 2 的实例）→ 拒绝。
         * 这正是旧逻辑会误杀的情形（旧逻辑只看名）。 */
        {
            lea_appclose_candidate_t c2 = cand;
            c2.session_id = 2;
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "session-mismatch") == 0,
                  "appclose-other-session-rejected");
        }
        /* 负向 2：同会话、但另一用户 SID（同会话多用户／提权冒名）→ 拒绝。 */
        {
            lea_appclose_candidate_t c2 = cand;
            snprintf(c2.user_sid, sizeof(c2.user_sid), "%s",
                     "S-1-5-21-111-222-333-1002");
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "sid-mismatch") == 0,
                  "appclose-other-user-rejected");
        }
        /* 负向 3：同名、但另一用户的安装路径（Bob 的一份拷贝）→ 拒绝。 */
        {
            lea_appclose_candidate_t c2 = cand;
            snprintf(c2.image_path, sizeof(c2.image_path), "%s",
                     "C:\\Users\\Bob\\AppData\\Local\\Programs\\QFRemote\\QFRemote.exe");
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "path-mismatch") == 0,
                  "appclose-other-user-path-rejected");
        }
        /* 负向 4：同名、但任意其他目录的副本（如 C:\Temp 下的同名 exe）→ 拒绝。 */
        {
            lea_appclose_candidate_t c2 = cand;
            snprintf(c2.image_path, sizeof(c2.image_path), "%s",
                     "C:\\Temp\\QFRemote.exe");
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "path-mismatch") == 0,
                  "appclose-other-path-rejected");
        }
        /* 负向 5：仅名匹配的旧逻辑等价输入——会话、SID、路径全错，只剩名对
         * （旧代码 _wcsicmp(szExeFile,"QFRemote.exe")==0 即杀）→ 必须拒绝。
         * 修前复现：此输入在旧逻辑下会被杀；修后本断言通过即缺陷已堵。 */
        {
            lea_appclose_candidate_t c2;
            memset(&c2, 0, sizeof(c2));
            c2.pid = 9999;
            c2.session_id = 3;
            snprintf(c2.user_sid, sizeof(c2.user_sid), "%s",
                     "S-1-5-21-999-888-777-500");
            snprintf(c2.image_path, sizeof(c2.image_path), "%s",
                     "D:\\Portable\\QFRemote.exe");
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)),
                  "appclose-name-only-rejected");
        }
        /* 负向 6：SID 未知（探测失败）→ fail-closed，不放行。 */
        {
            lea_appclose_candidate_t c2 = cand;
            c2.user_sid[0] = '\0';
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "unknown-sid") == 0,
                  "appclose-unknown-sid-rejected");
        }
        /* 负向 7：路径未知 → fail-closed。 */
        {
            lea_appclose_candidate_t c2 = cand;
            c2.image_path[0] = '\0';
            CHECK(!lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)) &&
                  strcmp(reason, "unknown-path") == 0,
                  "appclose-unknown-path-rejected");
        }
        /* 负向 8：被授权会话非法（会话 0 服务会话／无活动控制台会话）→ 拒绝。 */
        {
            lea_appclose_authorized_t a2 = auth;
            a2.session_id = 0;
            CHECK(!lea_appclose_target_allowed(&cand, &a2, reason, sizeof(reason)) &&
                  strcmp(reason, "bad-session") == 0,
                  "appclose-session0-rejected");
            a2.session_id = 0xFFFFFFFFUL;
            CHECK(!lea_appclose_target_allowed(&cand, &a2, reason, sizeof(reason)) &&
                  strcmp(reason, "bad-session") == 0,
                  "appclose-no-console-session-rejected");
        }
        /* PID 钉死：指定 process_id 时只许碰该 PID。 */
        {
            lea_appclose_authorized_t a2 = auth;
            a2.pid = 1234;
            CHECK(lea_appclose_target_allowed(&cand, &a2, reason, sizeof(reason)),
                  "appclose-pinned-pid-match-allowed");
            lea_appclose_candidate_t c2 = cand;
            c2.pid = 5678;
            CHECK(!lea_appclose_target_allowed(&c2, &a2, reason, sizeof(reason)) &&
                  strcmp(reason, "pid-mismatch") == 0,
                  "appclose-pinned-pid-other-rejected");
        }
        /* 创建时刻钉死（防 PID 复用）：不等／未知一律拒绝。 */
        {
            lea_appclose_authorized_t a2 = auth;
            a2.pid = 1234;
            a2.create_time = 132000000000000000ULL;
            CHECK(lea_appclose_target_allowed(&cand, &a2, reason, sizeof(reason)),
                  "appclose-create-time-match-allowed");
            lea_appclose_candidate_t c2 = cand;
            c2.create_time = 132000000000000001ULL;
            CHECK(!lea_appclose_target_allowed(&c2, &a2, reason, sizeof(reason)) &&
                  strcmp(reason, "create-time-mismatch") == 0,
                  "appclose-create-time-other-rejected");
            c2.create_time = 0;
            CHECK(!lea_appclose_target_allowed(&c2, &a2, reason, sizeof(reason)) &&
                  strcmp(reason, "create-time-mismatch") == 0,
                  "appclose-create-time-unknown-rejected");
        }
        /* 路径 Windows 语义：大小写／斜杠方向不同但同一路径 → 放行；含 ..
         * 但规范化后同一路径 → 放行。 */
        {
            lea_appclose_candidate_t c2 = cand;
            snprintf(c2.image_path, sizeof(c2.image_path), "%s",
                     "c:/users/alice/appdata/local/programs/qfremote/qfremote.exe");
            CHECK(lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)),
                  "appclose-path-case-slash-allowed");
            snprintf(c2.image_path, sizeof(c2.image_path), "%s",
                     "C:\\Users\\Alice\\AppData\\Local\\Programs\\QFRemote\\..\\QFRemote\\QFRemote.exe");
            CHECK(lea_appclose_target_allowed(&c2, &auth, reason, sizeof(reason)),
                  "appclose-path-dotdot-allowed");
        }
        /* 空指针 fail-closed。 */
        CHECK(!lea_appclose_target_allowed(NULL, &auth, reason, sizeof(reason)),
              "appclose-null-cand-rejected");
        CHECK(!lea_appclose_target_allowed(&cand, NULL, reason, sizeof(reason)),
              "appclose-null-auth-rejected");
        /* params.process_id 解析（handler 用 lea_json_top_level_long 读
         * params_raw）：正常值／缺失／非法字符串须区分。 */
        {
            long long v = 0;
            CHECK(lea_json_top_level_long(
                      "{\"process_name\":\"QFRemote.exe\",\"process_id\":1234}",
                      "process_id", &v) == 1 && v == 1234,
                  "appclose-params-pid-parsed");
            CHECK(lea_json_top_level_long(
                      "{\"process_name\":\"QFRemote.exe\"}",
                      "process_id", &v) == 0,
                  "appclose-params-pid-missing");
            CHECK(lea_json_top_level_long(
                      "{\"process_name\":\"QFRemote.exe\",\"process_id\":\"1234\"}",
                      "process_id", &v) == -1,
                  "appclose-params-pid-string-rejected");
        }
    }

    /* ---- A16-S2：结构化调用方拒绝诊断（裁决 §四） ----
     * 覆盖纯 C 层：会话状态名映射（10 个 WTS_CONNECTSTATE_CLASS 值＋未
     * 知值）／诊断行九字段齐全／未知字段打 unknown／含空格路径加引号／
     * 小缓冲截断仍 NUL 结尾。QFRLEA.c 内逻辑（lea_collect_caller_identity
     * 的会话状态关、internal_caller_allowed 的记行）不在单测覆盖内，须
     * Windows 真机按 test/a16s2-session-vectors.ps1 的 8 向量补验。 */
    {
        /* 会话状态名：10 个枚举值逐一映射，未知值打 unknown。 */
        CHECK_STR_EQ(lea_session_state_name(0), "WTSActive", "diag-state-active");
        CHECK_STR_EQ(lea_session_state_name(1), "WTSConnected", "diag-state-connected");
        CHECK_STR_EQ(lea_session_state_name(2), "WTSConnectQuery", "diag-state-connectquery");
        CHECK_STR_EQ(lea_session_state_name(3), "WTSShadow", "diag-state-shadow");
        CHECK_STR_EQ(lea_session_state_name(4), "WTSDisconnected", "diag-state-disconnected");
        CHECK_STR_EQ(lea_session_state_name(5), "WTSIdle", "diag-state-idle");
        CHECK_STR_EQ(lea_session_state_name(6), "WTSListen", "diag-state-listen");
        CHECK_STR_EQ(lea_session_state_name(7), "WTSReset", "diag-state-reset");
        CHECK_STR_EQ(lea_session_state_name(8), "WTSDown", "diag-state-down");
        CHECK_STR_EQ(lea_session_state_name(9), "WTSInit", "diag-state-init");
        CHECK_STR_EQ(lea_session_state_name(99), "unknown", "diag-state-unknown-value");
        CHECK_STR_EQ(lea_session_state_name(LEA_DIAG_UNKNOWN_ID), "unknown",
                     "diag-state-unknown-sentinel");
        /* 断开 RDP 向量：九字段齐全，reason 与 reject_stage 同为
         * session-disconnected，会话态为 WTSDisconnected。 */
        {
            lea_caller_diag_t d;
            char line[1024];
            memset(&d, 0, sizeof(d));
            d.client_pid = 5032;
            d.parent_pid = 1148;
            d.client_image = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\QFRemote\\LEA\\qf-lea-client.exe";
            d.parent_image = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\QFRemote\\QFRemote.exe";
            d.client_session_id = 2;
            d.parent_session_id = 2;
            d.session_state = 4; /* WTSDisconnected */
            d.reason = "session-disconnected";
            d.win32_error = 0;
            CHECK(lea_format_caller_diag(line, sizeof(line), &d),
                  "diag-disconnected-formatted");
            CHECK(strstr(line, "internal-allow: reject ") == line,
                  "diag-disconnected-prefix");
            CHECK(strstr(line, "reason=session-disconnected") != NULL,
                  "diag-disconnected-reason");
            CHECK(strstr(line, "reject_stage=session-disconnected") != NULL,
                  "diag-disconnected-stage");
            CHECK(strstr(line, "client_pid=5032") != NULL, "diag-disconnected-cpid");
            CHECK(strstr(line, "parent_pid=1148") != NULL, "diag-disconnected-ppid");
            CHECK(strstr(line, "client_image=\"C:\\Users\\Administrator\\AppData\\Local\\Programs\\QFRemote\\LEA\\qf-lea-client.exe\"") != NULL,
                  "diag-disconnected-cimage");
            CHECK(strstr(line, "parent_image=\"C:\\Users\\Administrator\\AppData\\Local\\Programs\\QFRemote\\QFRemote.exe\"") != NULL,
                  "diag-disconnected-pimage");
            CHECK(strstr(line, "client_session_id=2") != NULL, "diag-disconnected-csess");
            CHECK(strstr(line, "parent_session_id=2") != NULL, "diag-disconnected-psess");
            CHECK(strstr(line, "session_state=WTSDisconnected") != NULL,
                  "diag-disconnected-state");
            CHECK(strstr(line, "win32_error=0") != NULL, "diag-disconnected-winerr");
        }
        /* 会话失配向量：父子会话不同，win32_error 为 API 失败值。 */
        {
            lea_caller_diag_t d;
            char line[1024];
            memset(&d, 0, sizeof(d));
            d.client_pid = 6000;
            d.parent_pid = 5032;
            d.client_image = "C:\\QFRemote\\LEA\\qf-lea-client.exe";
            d.parent_image = "C:\\QFRemote\\QFRemote.exe";
            d.client_session_id = 2;
            d.parent_session_id = 1;
            d.session_state = 0; /* WTSActive */
            d.reason = "session-mismatch";
            d.win32_error = 0;
            CHECK(lea_format_caller_diag(line, sizeof(line), &d),
                  "diag-mismatch-formatted");
            CHECK(strstr(line, "reason=session-mismatch") != NULL,
                  "diag-mismatch-reason");
            CHECK(strstr(line, "client_session_id=2") != NULL, "diag-mismatch-csess");
            CHECK(strstr(line, "parent_session_id=1") != NULL, "diag-mismatch-psess");
            CHECK(strstr(line, "session_state=WTSActive") != NULL,
                  "diag-mismatch-state");
        }
        /* 未采集到的字段：父 PID／父镜像／父会话未知时打 unknown／空串，
         * 不与真实会话 0 混淆（image-mismatch 在父进程发现前即拒）。 */
        {
            lea_caller_diag_t d;
            char line[1024];
            memset(&d, 0, sizeof(d));
            d.client_pid = 6000;
            d.parent_pid = 0;
            d.client_image = "C:\\Temp\\qf-lea-client.exe";
            d.parent_image = NULL;
            d.client_session_id = 2;
            d.parent_session_id = LEA_DIAG_UNKNOWN_ID;
            d.session_state = LEA_DIAG_UNKNOWN_ID;
            d.reason = "image-mismatch";
            d.win32_error = 0;
            CHECK(lea_format_caller_diag(line, sizeof(line), &d),
                  "diag-unknown-formatted");
            CHECK(strstr(line, "parent_pid=0") != NULL, "diag-unknown-ppid");
            CHECK(strstr(line, "parent_image=\"\"") != NULL, "diag-unknown-pimage");
            CHECK(strstr(line, "parent_session_id=unknown") != NULL,
                  "diag-unknown-psess");
            CHECK(strstr(line, "session_state=unknown") != NULL,
                  "diag-unknown-state");
            CHECK(strstr(line, "parent_session_id=0") == NULL,
                  "diag-unknown-no-fake-session0");
        }
        /* 含空格路径：镜像值加双引号，不截断字段。 */
        {
            lea_caller_diag_t d;
            char line[1024];
            memset(&d, 0, sizeof(d));
            d.client_pid = 1;
            d.parent_pid = 2;
            d.client_image = "C:\\Program Files\\QFRemote\\LEA\\qf-lea-client.exe";
            d.parent_image = "C:\\Program Files\\QFRemote\\QFRemote.exe";
            d.client_session_id = 1;
            d.parent_session_id = 1;
            d.session_state = 0;
            d.reason = "ok";
            d.win32_error = 0;
            CHECK(lea_format_caller_diag(line, sizeof(line), &d),
                  "diag-space-path-formatted");
            CHECK(strstr(line, "client_image=\"C:\\Program Files\\QFRemote\\LEA\\qf-lea-client.exe\"") != NULL,
                  "diag-space-path-quoted");
        }
        /* 小缓冲：截断仍 NUL 结尾、返回 0；NULL／0 长缓冲 fail-closed。 */
        {
            lea_caller_diag_t d;
            char line[1024];
            char tiny[16];
            memset(&d, 0, sizeof(d));
            d.client_pid = 5032;
            d.reason = "session-disconnected";
            CHECK(lea_format_caller_diag(line, sizeof(line), &d),
                  "diag-full-buffer-ok");
            CHECK(!lea_format_caller_diag(tiny, sizeof(tiny), &d) &&
                  tiny[sizeof(tiny) - 1] == '\0',
                  "diag-tiny-buffer-truncated-nul");
            CHECK(!lea_format_caller_diag(NULL, sizeof(line), &d),
                  "diag-null-out-rejected");
            CHECK(!lea_format_caller_diag(line, 0, &d), "diag-zero-size-rejected");
            CHECK(!lea_format_caller_diag(line, sizeof(line), NULL),
                  "diag-null-diag-rejected");
        }
    }

    /* ---- A16-S2 收口：统一拒绝理由枚举（裁决问题 2）＋ emergency-stop
     * 诊断行（裁决问题 1） ----
     * 覆盖纯 C 层：细原因→统一理由全映射表（8 个统一值全覆盖；保底值
     * 不覆盖已确定的细分原因；NULL／空串／未知细原因落保底）／
     * emergency-stop 诊断行十四字段齐全／未知字段记 null 不编造／
     * WTSDisconnected 只记不判（行内出现状态名，decision 由调用方定）／
     * 会话 0 是真实值（system-service 分支照实记 0，不记 null）／小缓冲
     * 截断仍 NUL 结尾。QFRLEA.c 内逻辑（双分支 admission、一次判定三处
     * 共用、停控持久化与恢复票据）不在单测覆盖内，须 Windows 真机按
     * test/a16s2-emergency-stop-vectors.ps1 的 6 场景补验。 */
    {
        /* 统一理由：8 个值逐一命中。 */
        CHECK_STR_EQ(lea_unified_reject_reason("image-mismatch"),
                     "client-path-mismatch", "unified-image-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-check-failed"),
                     "parent-image-invalid", "unified-parent-check-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("system-parent-invalid"),
                     "parent-image-invalid", "unified-system-parent-invalid");
        CHECK_STR_EQ(lea_unified_reject_reason("session-mismatch"),
                     "session-mismatch", "unified-session-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("session-disconnected"),
                     "session-disconnected", "unified-session-disconnected");
        CHECK_STR_EQ(lea_unified_reject_reason("session-not-active"),
                     "session-not-active", "unified-session-not-active");
        CHECK_STR_EQ(lea_unified_reject_reason("sid-mismatch"),
                     "user-sid-mismatch", "unified-sid-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("logon-mismatch"),
                     "user-sid-mismatch", "unified-logon-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("system-sid-mismatch"),
                     "user-sid-mismatch", "unified-system-sid-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("system-logon-mismatch"),
                     "user-sid-mismatch", "unified-system-logon-mismatch");
        CHECK_STR_EQ(lea_unified_reject_reason("no-client-pid"),
                     "identity-query-failed", "unified-no-client-pid");
        CHECK_STR_EQ(lea_unified_reject_reason("open-process-failed"),
                     "identity-query-failed", "unified-open-process-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("image-query-failed"),
                     "identity-query-failed", "unified-image-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("caller-session-query-failed"),
                     "identity-query-failed", "unified-caller-session-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("caller-session-0"),
                     "identity-query-failed", "unified-caller-session-0");
        CHECK_STR_EQ(lea_unified_reject_reason("caller-time-query-failed"),
                     "identity-query-failed", "unified-caller-time-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("caller-token-failed"),
                     "identity-query-failed", "unified-caller-token-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-not-found"),
                     "identity-query-failed", "unified-parent-not-found");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-open-failed"),
                     "identity-query-failed", "unified-parent-open-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-token-failed"),
                     "identity-query-failed", "unified-parent-token-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-session-query-failed"),
                     "identity-query-failed", "unified-parent-session-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-image-query-failed"),
                     "identity-query-failed", "unified-parent-image-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("session-state-query-failed"),
                     "identity-query-failed", "unified-session-state-query-failed");
        CHECK_STR_EQ(lea_unified_reject_reason("parent-create-time-after-caller"),
                     "identity-query-failed", "unified-parent-create-time-after-caller");
        /* 保底值：NULL／空串／未知细原因／"ok" 一律落保底，绝不反写细分。 */
        CHECK_STR_EQ(lea_unified_reject_reason(NULL),
                     "internal-caller-not-allowed", "unified-null-fallback");
        CHECK_STR_EQ(lea_unified_reject_reason(""),
                     "internal-caller-not-allowed", "unified-empty-fallback");
        CHECK_STR_EQ(lea_unified_reject_reason("bogus-reason-xyz"),
                     "internal-caller-not-allowed", "unified-unknown-fallback");
        CHECK_STR_EQ(lea_unified_reject_reason("ok"),
                     "internal-caller-not-allowed", "unified-ok-fallback");
        /* emergency-stop 诊断：放行行（local-client，WTSActive，无活动停控）。 */
        {
            lea_emergency_stop_diag_t d;
            char line[1408];
            memset(&d, 0, sizeof(d));
            d.decision = "allow";
            d.reason = "ok";
            d.source_type = "local-client";
            d.client_pid = 5032;
            d.parent_pid = 1148;
            d.client_image = "C:\\\\QFRemote\\\\LEA\\\\qf-lea-client.exe";
            d.parent_image = "C:\\\\QFRemote\\\\QFRemote.exe";
            d.client_session_id = 2;
            d.parent_session_id = 2;
            d.session_state = 0; /* WTSActive */
            d.win32_error = 0;
            d.stop_id = "none";
            CHECK(lea_format_emergency_stop_diag(line, sizeof(line), &d),
                  "emerg-allow-formatted");
            CHECK(strstr(line, "emergency-stop-allow: decision=allow") == line,
                  "emerg-allow-prefix");
            CHECK(strstr(line, "admission_type=emergency-stop") != NULL,
                  "emerg-allow-admission-type");
            CHECK(strstr(line, "source_type=local-client") != NULL,
                  "emerg-allow-source-type");
            CHECK(strstr(line, "reason=ok") != NULL, "emerg-allow-reason");
            CHECK(strstr(line, "client_pid=5032") != NULL, "emerg-allow-cpid");
            CHECK(strstr(line, "parent_pid=1148") != NULL, "emerg-allow-ppid");
            CHECK(strstr(line, "client_session_id=2") != NULL, "emerg-allow-csess");
            CHECK(strstr(line, "parent_session_id=2") != NULL, "emerg-allow-psess");
            CHECK(strstr(line, "session_state=WTSActive") != NULL,
                  "emerg-allow-state");
            CHECK(strstr(line, "win32_error=0") != NULL, "emerg-allow-winerr");
            CHECK(strstr(line, "stop_id=none") != NULL, "emerg-allow-stopid");
        }
        /* emergency-stop 诊断：拒绝行（WTSDisconnected 只记不判——状态名
         * 出现在行里，但 decision=reject 的原因是 image-mismatch；另记
         * 已活动的停控事件 id）。 */
        {
            lea_emergency_stop_diag_t d;
            char line[1408];
            memset(&d, 0, sizeof(d));
            d.decision = "reject";
            d.reason = "image-mismatch";
            d.source_type = "local-client";
            d.client_pid = 6000;
            d.parent_pid = 5032;
            d.client_image = "C:\\\\Temp\\\\evil.exe";
            d.parent_image = "C:\\\\QFRemote\\\\QFRemote.exe";
            d.client_session_id = 2;
            d.parent_session_id = 2;
            d.session_state = 4; /* WTSDisconnected */
            d.win32_error = 0;
            d.stop_id = "estop-3-1763412000";
            CHECK(lea_format_emergency_stop_diag(line, sizeof(line), &d),
                  "emerg-reject-formatted");
            CHECK(strstr(line, "decision=reject") != NULL, "emerg-reject-decision");
            CHECK(strstr(line, "reason=image-mismatch") != NULL,
                  "emerg-reject-reason");
            CHECK(strstr(line, "reject_stage=image-mismatch") != NULL,
                  "emerg-reject-stage");
            CHECK(strstr(line, "session_state=WTSDisconnected") != NULL,
                  "emerg-reject-state-recorded");
            CHECK(strstr(line, "stop_id=estop-3-1763412000") != NULL,
                  "emerg-reject-stopid");
            CHECK(strstr(line, "client_image=\"C:\\\\Temp\\\\evil.exe\"") != NULL,
                  "emerg-reject-cimage");
        }
        /* emergency-stop 诊断：未知字段记 null，不编造（父进程发现前即拒）。 */
        {
            lea_emergency_stop_diag_t d;
            char line[1408];
            memset(&d, 0, sizeof(d));
            d.decision = "reject";
            d.reason = "no-client-pid";
            d.source_type = "unknown";
            d.client_pid = 0;
            d.parent_pid = 0;
            d.client_image = NULL;
            d.parent_image = NULL;
            d.client_session_id = LEA_DIAG_UNKNOWN_ID;
            d.parent_session_id = LEA_DIAG_UNKNOWN_ID;
            d.session_state = LEA_DIAG_UNKNOWN_ID;
            d.win32_error = 5;
            d.stop_id = NULL;
            CHECK(lea_format_emergency_stop_diag(line, sizeof(line), &d),
                  "emerg-null-formatted");
            CHECK(strstr(line, "client_pid=null") != NULL, "emerg-null-cpid");
            CHECK(strstr(line, "parent_pid=null") != NULL, "emerg-null-ppid");
            CHECK(strstr(line, "client_image=null") != NULL, "emerg-null-cimage");
            CHECK(strstr(line, "parent_image=null") != NULL, "emerg-null-pimage");
            CHECK(strstr(line, "client_session_id=null") != NULL, "emerg-null-csess");
            CHECK(strstr(line, "parent_session_id=null") != NULL, "emerg-null-psess");
            CHECK(strstr(line, "session_state=null") != NULL, "emerg-null-state");
            CHECK(strstr(line, "win32_error=5") != NULL, "emerg-null-winerr");
            CHECK(strstr(line, "stop_id=null") != NULL, "emerg-null-stopid");
            CHECK(strstr(line, "client_session_id=0") == NULL,
                  "emerg-null-no-fake-session0");
        }
        /* emergency-stop 诊断：system-service 分支——会话 0 是真实值，照实记 0。 */
        {
            lea_emergency_stop_diag_t d;
            char line[1408];
            memset(&d, 0, sizeof(d));
            d.decision = "allow";
            d.reason = "ok";
            d.source_type = "system-service";
            d.client_pid = 1234;
            d.parent_pid = 700;
            d.client_image = "C:\\\\QFRemote\\\\LEA\\\\qf-lea-client.exe";
            d.parent_image = "C:\\\\Windows\\\\System32\\\\services.exe";
            d.client_session_id = 0;
            d.parent_session_id = 0;
            d.session_state = 0; /* WTSActive */
            d.win32_error = 0;
            d.stop_id = "none";
            CHECK(lea_format_emergency_stop_diag(line, sizeof(line), &d),
                  "emerg-sys-formatted");
            CHECK(strstr(line, "source_type=system-service") != NULL,
                  "emerg-sys-source-type");
            CHECK(strstr(line, "client_session_id=0") != NULL,
                  "emerg-sys-csess-zero-real");
            CHECK(strstr(line, "parent_session_id=0") != NULL,
                  "emerg-sys-psess-zero-real");
            CHECK(strstr(line, "parent_image=\"C:\\\\Windows\\\\System32\\\\services.exe\"") != NULL,
                  "emerg-sys-pimage");
        }
        /* emergency-stop 诊断：小缓冲截断仍 NUL 结尾；NULL／0 长缓冲 fail-closed。 */
        {
            lea_emergency_stop_diag_t d;
            char line[1408];
            char tiny[16];
            memset(&d, 0, sizeof(d));
            d.decision = "reject";
            d.reason = "image-mismatch";
            d.source_type = "local-client";
            d.client_pid = 6000;
            CHECK(lea_format_emergency_stop_diag(line, sizeof(line), &d),
                  "emerg-full-buffer-ok");
            CHECK(!lea_format_emergency_stop_diag(tiny, sizeof(tiny), &d) &&
                  tiny[sizeof(tiny) - 1] == '\0',
                  "emerg-tiny-buffer-truncated-nul");
            CHECK(!lea_format_emergency_stop_diag(NULL, sizeof(line), &d),
                  "emerg-null-out-rejected");
            CHECK(!lea_format_emergency_stop_diag(line, 0, &d),
                  "emerg-zero-size-rejected");
            CHECK(!lea_format_emergency_stop_diag(line, sizeof(line), NULL),
                  "emerg-null-diag-rejected");
        }
    }

    /* ---------- emergency_stop：离线紧急停控（GPT 2026-11-18 裁决问题 1、3、六节） ----------
     * 覆盖纯 C 层：恢复票据规范串（与 lea-core.js recoveryTicketSigningBytes
     * 逐行一致）／严格解析／同步回执规范串／停控状态 JSON 往返／标记文件
     * 读写与 fail-closed／磁盘满写失败／已用票据记录与重放拒绝／恢复
     * 判定纯函数／启动对账各情形／状态快照叠加／命令面隔离断言。
     * QFRLEA.c 内逻辑（专用 admission、停控门、恢复提交顺序）不在单测
     * 覆盖内，须 Wine／腾讯真机补验（见 REPORT.md 待验清单）。 */
    {
        /* 1. 恢复票据规范串：13 行 \n 连接，无尾换行。 */
        lea_recovery_ticket_t tk;
        memset(&tk, 0, sizeof(tk));
        snprintf(tk.type, sizeof(tk.type), "%s", LEA_RECOVERY_TICKET_TYPE);
        snprintf(tk.account_id, sizeof(tk.account_id), "%s", "alice");
        snprintf(tk.device_id, sizeof(tk.device_id), "%s", "node-1");
        snprintf(tk.stop_event_id, sizeof(tk.stop_event_id), "%s", "estop-3-1763412000");
        tk.binding_epoch = 3; tk.grant_epoch = 2; tk.recovery_epoch = 5;
        snprintf(tk.scope, sizeof(tk.scope), "%s", "device-control");
        snprintf(tk.ticket_id, sizeof(tk.ticket_id), "%s", "rtk-0123456789abcdef0123456789abcdef");
        tk.issued_at = 1763412000; tk.expires_at = 1763415600;
        snprintf(tk.auth_context, sizeof(tk.auth_context), "%s", "password+mfa@1763412000");
        snprintf(tk.signature, sizeof(tk.signature), "%s", "AAECAwQFBgc=");
        char canon[2048];
        CHECK(lea_recovery_ticket_canonical(&tk, canon, sizeof(canon)), "estop-canon-ok");
        CHECK_STR_EQ(canon,
            "qfr-lea-recovery-ticket-v1\nemergency_stop_recovery\nalice\nnode-1\n"
            "estop-3-1763412000\n3\n2\n5\ndevice-control\n"
            "rtk-0123456789abcdef0123456789abcdef\n1763412000\n1763415600\n"
            "password+mfa@1763412000", "estop-canon-exact");
        /* 规范串拒绝：类型错／scope 含空格／ticket_id 为空。 */
        lea_recovery_ticket_t bad = tk;
        snprintf(bad.type, sizeof(bad.type), "%s", "binding");
        CHECK(!lea_recovery_ticket_canonical(&bad, canon, sizeof(canon)), "estop-canon-bad-type");
        bad = tk;
        snprintf(bad.scope, sizeof(bad.scope), "%s", "device control");
        CHECK(!lea_recovery_ticket_canonical(&bad, canon, sizeof(canon)), "estop-canon-bad-scope");
        bad = tk;
        bad.ticket_id[0] = '\0';
        CHECK(!lea_recovery_ticket_canonical(&bad, canon, sizeof(canon)), "estop-canon-empty-ticket");
        /* 跨语言互通：下行签名由 Node（测试种子 bytes(range(32))，与
         * LEA_TEST_PUBKEY_HEX 同源）对 estop-canon-exact 规范串签出；
         * C 端 lea_verify_ticket_signature 须验过，篡改规范串即不过。
         * 只在公钥构建跑（其余构建无公钥，验签恒报未配置）。 */
#ifdef LEA_SERVER_PUBKEY_HEX
        {
            char reason[128] = { 0 };
            CHECK(lea_verify_ticket_signature(
                      "itPw5205xtKmVLktKn9zt5g6oojAMQSuBEToa1O05bns1xh8GiwKmmW+yO38ZmCP+jeyQiUQtXxIzeS3QEwLBQ==",
                      canon, reason, sizeof(reason)),
                  "estop-interop-js-signed-ticket-verifies");
            char bad_canon[2048];
            snprintf(bad_canon, sizeof(bad_canon), "%s", canon);
            bad_canon[strlen(bad_canon) - 1] = 'X';
            CHECK(!lea_verify_ticket_signature(
                      "itPw5205xtKmVLktKn9zt5g6oojAMQSuBEToa1O05bns1xh8GiwKmmW+yO38ZmCP+jeyQiUQtXxIzeS3QEwLBQ==",
                      bad_canon, reason, sizeof(reason)),
                  "estop-interop-tampered-canonical-rejected");
        }
#endif
        /* 2. 严格解析：全字段通过；缺 expires_at／缺 auth_context／类型错／
         * scope 非法／签名缺失一律拒绝。 */
        char tj[2048];
        snprintf(tj, sizeof(tj),
                 "{\"type\":\"emergency_stop_recovery\",\"account_id\":\"alice\",\"device_id\":\"node-1\","
                 "\"stop_event_id\":\"estop-3-1763412000\",\"binding_epoch\":3,\"grant_epoch\":2,"
                 "\"recovery_epoch\":5,\"scope\":\"device-control\",\"ticket_id\":\"rtk-0123456789abcdef0123456789abcdef\","
                 "\"issued_at\":1763412000,\"expires_at\":1763415600,\"auth_context\":\"password+mfa@1763412000\","
                 "\"ticket_signature\":\"AAECAwQFBgc=\"}");
        lea_recovery_ticket_t pt;
        CHECK(lea_parse_recovery_ticket(tj, &pt), "estop-parse-ok");
        CHECK(pt.recovery_epoch == 5 && pt.binding_epoch == 3 && pt.grant_epoch == 2 &&
              strcmp(pt.stop_event_id, "estop-3-1763412000") == 0 &&
              strcmp(pt.auth_context, "password+mfa@1763412000") == 0, "estop-parse-fields");
        char tj2[2048];
        snprintf(tj2, sizeof(tj2),
                 "{\"type\":\"binding\",\"account_id\":\"alice\",\"device_id\":\"node-1\","
                 "\"stop_event_id\":\"estop-3-1763412000\",\"binding_epoch\":3,\"grant_epoch\":2,"
                 "\"recovery_epoch\":5,\"scope\":\"device-control\",\"ticket_id\":\"rtk-0123456789abcdef0123456789abcdef\","
                 "\"issued_at\":1763412000,\"expires_at\":1763415600,\"auth_context\":\"x\","
                 "\"ticket_signature\":\"AAECAwQFBgc=\"}");
        CHECK(!lea_parse_recovery_ticket(tj2, &pt), "estop-parse-wrong-type");
        snprintf(tj2, sizeof(tj2),
                 "{\"type\":\"emergency_stop_recovery\",\"account_id\":\"alice\",\"device_id\":\"node-1\","
                 "\"stop_event_id\":\"estop-3-1763412000\",\"binding_epoch\":3,\"grant_epoch\":2,"
                 "\"recovery_epoch\":5,\"scope\":\"device-control\",\"ticket_id\":\"rtk-0123456789abcdef0123456789abcdef\","
                 "\"issued_at\":1763412000,\"auth_context\":\"x\","
                 "\"ticket_signature\":\"AAECAwQFBgc=\"}");
        CHECK(!lea_parse_recovery_ticket(tj2, &pt), "estop-parse-missing-expires");
        snprintf(tj2, sizeof(tj2),
                 "{\"type\":\"emergency_stop_recovery\",\"account_id\":\"alice\",\"device_id\":\"node-1\","
                 "\"stop_event_id\":\"estop-3-1763412000\",\"binding_epoch\":3,\"grant_epoch\":2,"
                 "\"recovery_epoch\":5,\"scope\":\"device control\",\"ticket_id\":\"rtk-0123456789abcdef0123456789abcdef\","
                 "\"issued_at\":1763412000,\"expires_at\":1763415600,\"auth_context\":\"x\","
                 "\"ticket_signature\":\"AAECAwQFBgc=\"}");
        CHECK(!lea_parse_recovery_ticket(tj2, &pt), "estop-parse-bad-scope");
        snprintf(tj2, sizeof(tj2),
                 "{\"type\":\"emergency_stop_recovery\",\"account_id\":\"alice\",\"device_id\":\"node-1\","
                 "\"stop_event_id\":\"estop-3-1763412000\",\"binding_epoch\":3,\"grant_epoch\":2,"
                 "\"recovery_epoch\":5,\"scope\":\"device-control\",\"ticket_id\":\"rtk-0123456789abcdef0123456789abcdef\","
                 "\"issued_at\":1763412000,\"expires_at\":1763415600,"
                 "\"ticket_signature\":\"AAECAwQFBgc=\"}");
        CHECK(!lea_parse_recovery_ticket(tj2, &pt), "estop-parse-missing-auth-context");
        /* 3. 同步回执规范串：头部＋4 行，与 lea-core.js emergencyStopSync
         * SigningBytes 逐行一致；synced_at<=0 拒绝。 */
        char sc[1024];
        CHECK(lea_emergency_stop_sync_canonical("estop-3-1763412000", "alice", "node-1",
                                                1763412100, sc, sizeof(sc)), "estop-sync-canon-ok");
        CHECK_STR_EQ(sc, "qfr-lea-emergency-stop-sync-v1\nestop-3-1763412000\nalice\nnode-1\n1763412100",
                     "estop-sync-canon-exact");
        CHECK(!lea_emergency_stop_sync_canonical("estop-3-1763412000", "alice", "node-1",
                                                 0, sc, sizeof(sc)), "estop-sync-canon-no-time");
        /* 4. 命令面隔离：恢复命令在命令表内（tier 0、dangerous、scope
         * muse.execute.dangerous），但 lea.emergency-stop／
         * lea.emergency-stop-sync 不在 A7 五命令集合内（不进 handle_internal）。 */
        const lea_command_spec_t *rspec = lea_command_spec("emergency_stop.recover");
        CHECK(rspec && rspec->dangerous == 1 && rspec->tier == 0, "estop-recover-spec");
        CHECK(rspec && rspec->required_scope &&
              strcmp(rspec->required_scope, "muse.execute.dangerous") == 0, "estop-recover-scope");
        CHECK(!lea_internal_state_command("lea.emergency-stop"), "estop-not-in-internal-five");
        CHECK(!lea_internal_state_command("lea.emergency-stop-sync"), "estop-sync-not-in-internal-five");
        CHECK(!lea_internal_state_command("emergency_stop.recover"), "estop-recover-not-in-internal-five");
        /* 5. 停控状态 JSON 往返；未闭合字符串即损坏（from_json 失败）。 */
        lea_emergency_stop_t st;
        lea_emergency_stop_init(&st);
        st.stopped = 1;
        snprintf(st.stop_event_id, sizeof(st.stop_event_id), "%s", "estop-3-1763412000");
        st.stop_seq = 3;
        snprintf(st.account_id, sizeof(st.account_id), "%s", "alice");
        snprintf(st.device_id, sizeof(st.device_id), "%s", "node-1");
        st.binding_epoch = 3; st.grant_epoch = 2; st.stopped_at = 1763412000;
        snprintf(st.sync_status, sizeof(st.sync_status), "%s", "pending");
        char sj[2048];
        CHECK(lea_emergency_stop_to_json(&st, sj, sizeof(sj)), "estop-json-enc");
        lea_emergency_stop_t st2;
        CHECK(lea_emergency_stop_from_json(sj, &st2), "estop-json-dec");
        CHECK(st2.stopped == 1 && st2.stop_seq == 3 && st2.binding_epoch == 3 &&
              st2.grant_epoch == 2 && st2.stopped_at == 1763412000 &&
              strcmp(st2.stop_event_id, "estop-3-1763412000") == 0 &&
              strcmp(st2.sync_status, "pending") == 0, "estop-json-roundtrip");
        CHECK(!lea_emergency_stop_from_json("{\"stopped\":true,\"stop_event_id\":\"estop-3-1763412000",
                                            &st2), "estop-json-unterminated-rejected");
        CHECK(!lea_emergency_stop_from_json("not json", &st2), "estop-json-nonobject-rejected");
        /* 6. 标记文件读写：全新目录缺失→0／未停控；写停控→读回；清除
         * （stopped=false＋cleared_by_*，文件不删）→未停控；写垃圾→
         * 读 -1 且判定为已停控（fail-closed）。 */
        char dir[] = "/tmp/lea-estop-test-XXXXXX";
        CHECK(mkdtemp(dir) != NULL, "estop-mkdtemp");
        if (dir[0]) {
            lea_emergency_stop_t m;
            CHECK(lea_local_emergency_stop_read(dir, &m) == 0, "estop-read-fresh-missing");
            CHECK(!lea_local_emergency_stopped(dir), "estop-fresh-not-stopped");
            lea_emergency_stop_t w;
            lea_emergency_stop_init(&w);
            w.stopped = 1;
            snprintf(w.stop_event_id, sizeof(w.stop_event_id), "%s", "estop-3-1763412000");
            w.stop_seq = 3;
            snprintf(w.account_id, sizeof(w.account_id), "%s", "alice");
            snprintf(w.device_id, sizeof(w.device_id), "%s", "node-1");
            w.binding_epoch = 3; w.grant_epoch = 2; w.stopped_at = 1763412000;
            CHECK(lea_local_emergency_stop_write(dir, &w), "estop-write-stopped");
            CHECK(lea_local_emergency_stopped(dir), "estop-stopped-after-write");
            lea_emergency_stop_t r;
            CHECK(lea_local_emergency_stop_read(dir, &r) == 1 && r.stopped && r.stop_seq == 3 &&
                  strcmp(r.account_id, "alice") == 0, "estop-read-back");
            w.stopped = 0;
            snprintf(w.cleared_by_ticket_id, sizeof(w.cleared_by_ticket_id), "%s", "rtk-0123456789abcdef0123456789abcdef");
            w.cleared_by_recovery_epoch = 5;
            w.cleared_at = 1763412100;
            w.last_recovery_epoch = 5;
            CHECK(lea_local_emergency_stop_write(dir, &w), "estop-write-cleared");
            CHECK(!lea_local_emergency_stopped(dir), "estop-not-stopped-after-clear");
            CHECK(lea_local_emergency_stop_read(dir, &r) == 1 && !r.stopped &&
                  strcmp(r.cleared_by_ticket_id, "rtk-0123456789abcdef0123456789abcdef") == 0 &&
                  r.last_recovery_epoch == 5, "estop-cleared-fields-kept");
            /* 磁盘满：停控 tmp 符号链接到 /dev/full，写新标记须报失败、
             * 旧标记完好、无 tmp 残留（写盘失败不能报告停控成功）。 */
            {
                char target[528], tmp[600];
                snprintf(target, sizeof(target), "%s/emergency-stop.json", dir);
                snprintf(tmp, sizeof(tmp), "%s.tmp.%lu", target, (unsigned long)getpid());
                lea_emergency_stop_t w2;
                lea_emergency_stop_init(&w2);
                w2.stopped = 1;
                snprintf(w2.stop_event_id, sizeof(w2.stop_event_id), "%s", "estop-9-1763413000");
                w2.stop_seq = 9;
                CHECK(symlink("/dev/full", tmp) == 0, "estop-full-setup-symlink");
                int wrc = lea_local_emergency_stop_write(dir, &w2);
                int intact = (lea_local_emergency_stop_read(dir, &r) == 1 && !r.stopped);
                int no_tmp = (access(tmp, F_OK) != 0);
                CHECK(wrc == 0 && intact && no_tmp, "estop-disk-full-write-fails-orig-intact");
                remove(tmp);
            }
            /* 损坏文件：写垃圾后读 -1、判定已停控（fail-closed）。 */
            {
                char target[528];
                snprintf(target, sizeof(target), "%s/emergency-stop.json", dir);
                FILE *f = fopen(target, "wb");
                if (f) { fputs("{\"stopped\":true,\"stop_event_id\":\"estop-", f); fclose(f); }
                CHECK(lea_local_emergency_stop_read(dir, &m) == -1, "estop-read-corrupt");
                CHECK(lea_local_emergency_stopped(dir), "estop-corrupt-fail-closed-stopped");
                remove(target);
            }
            /* 7. 已用票据记录：消费→pending；重放拒绝；代次单调；
             * mark_recovered→recovered；消费已恢复票据仍拒绝。 */
            {
                char status[64]; long long repoch = 0;
                CHECK(lea_local_recovery_ticket_consume(dir, "rtk-aaa", "estop-1-100", 1),
                      "estop-consume-ok");
                CHECK(lea_local_recovery_ticket_status(dir, "rtk-aaa", status, sizeof(status), &repoch) &&
                      strcmp(status, "consumed_pending_clear") == 0 && repoch == 1,
                      "estop-ticket-status-pending");
                CHECK(!lea_local_recovery_ticket_consume(dir, "rtk-aaa", "estop-1-100", 1),
                      "estop-consume-replay-rejected");
                CHECK(lea_local_recovery_max_epoch(dir) == 1, "estop-max-epoch-1");
                CHECK(lea_local_recovery_ticket_consume(dir, "rtk-bbb", "estop-1-100", 3),
                      "estop-consume-2");
                CHECK(lea_local_recovery_max_epoch(dir) == 3, "estop-max-epoch-3");
                CHECK(lea_local_recovery_ticket_mark_recovered(dir, "rtk-aaa"),
                      "estop-mark-recovered");
                CHECK(lea_local_recovery_ticket_status(dir, "rtk-aaa", status, sizeof(status), &repoch) &&
                      strcmp(status, "recovered") == 0, "estop-ticket-status-recovered");
                CHECK(!lea_local_recovery_ticket_consume(dir, "rtk-aaa", "estop-1-100", 1),
                      "estop-consume-after-recovered-rejected");
                CHECK(!lea_local_recovery_ticket_status(dir, "rtk-nope", status, sizeof(status), NULL),
                      "estop-ticket-status-missing");
                CHECK(!lea_local_recovery_ticket_mark_recovered(dir, "rtk-nope"),
                      "estop-mark-missing-rejected");
            }
            /* 8. 恢复判定纯函数：全过才允许；任一条件不满足即拒绝。 */
            {
                lea_emergency_stop_t mk;
                lea_emergency_stop_init(&mk);
                mk.stopped = 1;
                snprintf(mk.stop_event_id, sizeof(mk.stop_event_id), "%s", "estop-3-1763412000");
                snprintf(mk.account_id, sizeof(mk.account_id), "%s", "alice");
                snprintf(mk.device_id, sizeof(mk.device_id), "%s", "node-1");
                mk.grant_epoch = 2; mk.last_recovery_epoch = 4;
                lea_recovery_ticket_t good = tk; /* recovery_epoch=5, grant_epoch=2 */
                CHECK(lea_emergency_stop_recovery_allowed(&mk, &good, 4), "estop-allowed-good");
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 5),
                      "estop-allowed-epoch-not-greater-than-record");
                good.recovery_epoch = 4;
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 4),
                      "estop-allowed-epoch-equal-rejected");
                good.recovery_epoch = 5; good.grant_epoch = 1;
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 4),
                      "estop-allowed-grant-too-old");
                good.grant_epoch = 2;
                snprintf(good.stop_event_id, sizeof(good.stop_event_id), "%s", "estop-9-999");
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 4),
                      "estop-allowed-event-mismatch");
                snprintf(good.stop_event_id, sizeof(good.stop_event_id), "%s", "estop-3-1763412000");
                snprintf(good.account_id, sizeof(good.account_id), "%s", "bob");
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 4),
                      "estop-allowed-account-mismatch");
                snprintf(good.account_id, sizeof(good.account_id), "%s", "alice");
                mk.stopped = 0;
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, &good, 4),
                      "estop-allowed-not-stopped");
                CHECK(!lea_emergency_stop_recovery_allowed(NULL, &good, 4),
                      "estop-allowed-null-marker");
                CHECK(!lea_emergency_stop_recovery_allowed(&mk, NULL, 4),
                      "estop-allowed-null-ticket");
            }
            /* 9. 状态快照叠加：停控字段进 lea.status（经 lea_local_status_snapshot）。 */
            {
                lea_local_status_t sst;
                CHECK(lea_local_status_snapshot(dir, &sst), "estop-snap-ok");
                CHECK(sst.emergency_stopped == 0, "estop-snap-cleared-not-stopped");
                lea_emergency_stop_t w3;
                lea_emergency_stop_init(&w3);
                w3.stopped = 1;
                snprintf(w3.stop_event_id, sizeof(w3.stop_event_id), "%s", "estop-2-100");
                snprintf(w3.sync_status, sizeof(w3.sync_status), "%s", "pending");
                CHECK(lea_local_emergency_stop_write(dir, &w3), "estop-snap-write");
                CHECK(lea_local_status_snapshot(dir, &sst), "estop-snap-stopped-ok");
                CHECK(sst.emergency_stopped == 1 &&
                      strcmp(sst.emergency_stop_event_id, "estop-2-100") == 0 &&
                      strcmp(sst.emergency_sync_status, "pending") == 0, "estop-snap-stopped-fields");
                char sj2[4096];
                CHECK(lea_local_status_to_json(&sst, sj2, sizeof(sj2)), "estop-snap-json");
                CHECK(strstr(sj2, "\"emergency_stopped\":true") != NULL &&
                      strstr(sj2, "\"emergency_stop_event_id\":\"estop-2-100\"") != NULL,
                      "estop-snap-json-fields");
                lea_local_status_t sst2;
                CHECK(lea_local_status_from_json(sj2, &sst2) && sst2.emergency_stopped == 1,
                      "estop-snap-json-roundtrip");
            }
        }
        /* 10. 启动对账各情形（各用独立临时目录；审计日志放 logs/ 子目录）。 */
        {
            /* R1：全新目录，无标记无日志→0。 */
            char d1[] = "/tmp/lea-estop-rec1-XXXXXX";
            CHECK(mkdtemp(d1) != NULL, "estop-rec1-mkdtemp");
            if (d1[0]) CHECK(lea_local_emergency_stop_reconcile(d1, NULL) == 0, "estop-reconcile-fresh");
            /* R2：标记丢失＋审计最后一条终态是停控成功→重建（1）。 */
            char d2[] = "/tmp/lea-estop-rec2-XXXXXX";
            CHECK(mkdtemp(d2) != NULL, "estop-rec2-mkdtemp");
            if (d2[0]) {
                char logs[512], lp[600];
                snprintf(logs, sizeof(logs), "%s/logs", d2);
                mkdir(logs, 0700);
                snprintf(lp, sizeof(lp), "%s/lea-2026-11-18.jsonl", logs);
                FILE *f = fopen(lp, "w");
                if (f) {
                    fputs("{\"event\":\"emergency-stop\",\"result\":\"ok\",\"detail\":\"stop_event_id=estop-7-1763412000 stop_seq=7 grant_epoch=2\",\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3}\n", f);
                    fclose(f);
                }
                CHECK(lea_local_emergency_stop_reconcile(d2, logs) == 1, "estop-reconcile-rebuild");
                lea_emergency_stop_t m;
                CHECK(lea_local_emergency_stop_read(d2, &m) == 1 && m.stopped &&
                      strcmp(m.stop_event_id, "estop-7-1763412000") == 0 && m.stop_seq == 7 &&
                      strcmp(m.account_id, "alice") == 0, "estop-reconcile-rebuilt-marker");
            }
            /* R3：标记丢失＋审计最后一条终态是恢复成功→不重建（0）。 */
            char d3[] = "/tmp/lea-estop-rec3-XXXXXX";
            CHECK(mkdtemp(d3) != NULL, "estop-rec3-mkdtemp");
            if (d3[0]) {
                char logs[512], lp[600];
                snprintf(logs, sizeof(logs), "%s/logs", d3);
                mkdir(logs, 0700);
                snprintf(lp, sizeof(lp), "%s/lea-2026-11-18.jsonl", logs);
                FILE *f = fopen(lp, "w");
                if (f) {
                    fputs("{\"event\":\"emergency-stop\",\"result\":\"ok\",\"detail\":\"stop_event_id=estop-7-1763412000 stop_seq=7 grant_epoch=2\",\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3}\n", f);
                    fputs("{\"event\":\"emergency-stop-recover\",\"result\":\"recovered\",\"detail\":\"stop_event_id=estop-7-1763412000 ticket_id=rtk-x recovery_epoch=5\",\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3}\n", f);
                    fclose(f);
                }
                CHECK(lea_local_emergency_stop_reconcile(d3, logs) == 0, "estop-reconcile-recovered-no-rebuild");
                lea_emergency_stop_t m;
                CHECK(lea_local_emergency_stop_read(d3, &m) == 0, "estop-reconcile-recovered-no-marker");
            }
            /* R4：标记丢失＋票据已消费未清→按已停控重建最小标记（1）。 */
            char d4[] = "/tmp/lea-estop-rec4-XXXXXX";
            CHECK(mkdtemp(d4) != NULL, "estop-rec4-mkdtemp");
            if (d4[0]) {
                CHECK(lea_local_recovery_ticket_consume(d4, "rtk-p1", "estop-9-1763412000", 2),
                      "estop-rec4-consume");
                CHECK(lea_local_emergency_stop_reconcile(d4, NULL) == 1, "estop-reconcile-pending-rebuild");
                lea_emergency_stop_t m;
                CHECK(lea_local_emergency_stop_read(d4, &m) == 1 && m.stopped &&
                      strcmp(m.stop_event_id, "estop-9-1763412000") == 0, "estop-reconcile-pending-marker");
            }
            /* R5：标记在位已停控→无操作（0）。 */
            char d5[] = "/tmp/lea-estop-rec5-XXXXXX";
            CHECK(mkdtemp(d5) != NULL, "estop-rec5-mkdtemp");
            if (d5[0]) {
                lea_emergency_stop_t w;
                lea_emergency_stop_init(&w);
                w.stopped = 1;
                snprintf(w.stop_event_id, sizeof(w.stop_event_id), "%s", "estop-1-100");
                CHECK(lea_local_emergency_stop_write(d5, &w), "estop-rec5-write");
                CHECK(lea_local_emergency_stop_reconcile(d5, NULL) == 0, "estop-reconcile-stopped-noop");
            }
            /* R6：标记已清＋同事件票据仍 pending→补票据状态为 recovered（2）。 */
            char d6[] = "/tmp/lea-estop-rec6-XXXXXX";
            CHECK(mkdtemp(d6) != NULL, "estop-rec6-mkdtemp");
            if (d6[0]) {
                lea_emergency_stop_t w;
                lea_emergency_stop_init(&w);
                w.stopped = 0;
                snprintf(w.stop_event_id, sizeof(w.stop_event_id), "%s", "estop-5-100");
                snprintf(w.cleared_by_ticket_id, sizeof(w.cleared_by_ticket_id), "%s", "rtk-c1");
                w.cleared_by_recovery_epoch = 2;
                CHECK(lea_local_emergency_stop_write(d6, &w), "estop-rec6-write");
                CHECK(lea_local_recovery_ticket_consume(d6, "rtk-c1", "estop-5-100", 2),
                      "estop-rec6-consume");
                CHECK(lea_local_emergency_stop_reconcile(d6, NULL) == 2, "estop-reconcile-repair");
                char status[64];
                CHECK(lea_local_recovery_ticket_status(d6, "rtk-c1", status, sizeof(status), NULL) &&
                      strcmp(status, "recovered") == 0, "estop-reconcile-repaired-ticket");
            }
            /* R7：标记损坏→-1（不覆写损坏文件）。 */
            char d7[] = "/tmp/lea-estop-rec7-XXXXXX";
            CHECK(mkdtemp(d7) != NULL, "estop-rec7-mkdtemp");
            if (d7[0]) {
                char target[528];
                snprintf(target, sizeof(target), "%s/emergency-stop.json", d7);
                FILE *f = fopen(target, "wb");
                if (f) { fputs("{\"stopped\":true,\"stop_event_id\":\"estop-", f); fclose(f); }
                CHECK(lea_local_emergency_stop_reconcile(d7, NULL) == -1, "estop-reconcile-corrupt");
            }
            /* R8：标记丢失＋审计只有失败的停控 attempt→不重建（0）。 */
            char d8[] = "/tmp/lea-estop-rec8-XXXXXX";
            CHECK(mkdtemp(d8) != NULL, "estop-rec8-mkdtemp");
            if (d8[0]) {
                char logs[512], lp[600];
                snprintf(logs, sizeof(logs), "%s/logs", d8);
                mkdir(logs, 0700);
                snprintf(lp, sizeof(lp), "%s/lea-2026-11-18.jsonl", logs);
                FILE *f = fopen(lp, "w");
                if (f) {
                    fputs("{\"event\":\"emergency-stop\",\"result\":\"failed\",\"detail\":\"stop_event_id=estop-7-1763412000 stop_seq=7 grant_epoch=2\",\"account_id\":\"alice\",\"device_id\":\"node-1\",\"binding_epoch\":3}\n", f);
                    fclose(f);
                }
                CHECK(lea_local_emergency_stop_reconcile(d8, logs) == 0, "estop-reconcile-failed-stop-no-rebuild");
            }
        }
    }

    printf("\n==== LEA core tests: %d passed, %d failed ====\n", g_pass, g_fail);
    return g_fail ? 1 : 0;
}

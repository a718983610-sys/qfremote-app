package core

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// —— 测试脚手架：可控时钟＋实验保护器＋新引擎工厂 ——

type testClock struct{ t time.Time }

func (c *testClock) now() time.Time          { return c.t }
func (c *testClock) advance(d time.Duration) { c.t = c.t.Add(d) }

type fixture struct {
	dir   string
	clock *testClock
	prot  Protector
	cfg   DeviceConfig
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	prot, err := NewLabProtector(dir)
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{
		dir:   dir,
		clock: &testClock{t: time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)},
		prot:  prot,
		cfg: DeviceConfig{
			NodeID: "node//test-1", OwnerUsername: "owner@example.com",
			ServerHost: "127.0.0.1", ServerPort: 443, ComponentVersion: "2.0.0-test",
		},
	}
}

func (f *fixture) engine(t *testing.T) *Engine {
	t.Helper()
	audit := NewAuditLog(filepath.Join(f.dir, "audit.log"))
	e, err := NewEngine(NewStore(f.dir, f.prot), audit, f.cfg)
	if err != nil {
		t.Fatal(err)
	}
	e.SetClock(f.clock.now)
	return e
}

func (f *fixture) auditText(t *testing.T) string {
	t.Helper()
	raw, _ := os.ReadFile(filepath.Join(f.dir, "audit.log"))
	return string(raw)
}

const testPw = "Lock-Pass-123"

var suffixCounter int

func randSuffix() string {
	suffixCounter++
	return string(rune('a'+suffixCounter%26)) + string(rune('0'+suffixCounter/26%10)) + "-" + time.Now().Format("150405.000")
}

// 1) 上锁→输错→解锁成功全周期；密码作废；跨进程重载仍 Off；审计无明文。
func TestArmUnlockCycleAndVoiding(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	if r := e.Arm(testPw, "local", "local"); !r.OK {
		t.Fatalf("arm: %+v", r)
	}
	if st, _ := e.State(); st != StateLocked {
		t.Fatalf("state after arm = %s", st)
	}
	r := e.UnlockAttempt("wrong")
	if r.Code != CodeBadPassword || r.Remaining != 4 {
		t.Fatalf("wrong attempt: %+v", r)
	}
	if r := e.UnlockAttempt(testPw); !r.OK {
		t.Fatalf("unlock: %+v", r)
	}
	if st, _ := e.State(); st != StateOff {
		t.Fatalf("state after unlock = %s", st)
	}
	// 作废：重载引擎（模拟新进程）后旧密码不应残留——状态是 Off 且无哈希。
	e2 := f.engine(t)
	if st, _ := e2.State(); st != StateOff {
		t.Fatalf("reloaded state = %s", st)
	}
	if e2.st.PwHash != nil {
		t.Fatal("hash must be wiped after successful unlock")
	}
	// 已是 Off 时再解锁 → E_ALREADY_IN_STATE（密码确已作废，无从验证）
	if r := e2.UnlockAttempt(testPw); r.Code != CodeAlreadyInState {
		t.Fatalf("unlock-after-off code = %s", r.Code)
	}
	audit := f.auditText(t)
	for _, ev := range []string{`"arm"`, `"unlock-fail"`, `"unlock-ok"`} {
		if !strings.Contains(audit, ev) {
			t.Fatalf("audit missing %s", ev)
		}
	}
	if strings.Contains(audit, testPw) {
		t.Fatal("audit must never contain the plaintext password")
	}
}

// 2) 合并计数＋递增等待＋满 5 重启＋重启后密码仍有效、计数清零。
func TestFailureCounterWaitsAndReboot(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.Arm(testPw, "local", "local")

	for i := 1; i <= 2; i++ {
		if r := e.UnlockAttempt("bad"); r.Code != CodeBadPassword || r.FailCount != i {
			t.Fatalf("attempt %d: %+v", i, r)
		}
	}
	r := e.UnlockAttempt("bad") // 第 3 次 → 30 秒门
	if r.FailCount != 3 || r.WaitSec < 29 || r.WaitSec > 31 {
		t.Fatalf("attempt 3 should gate 30s: %+v", r)
	}
	r = e.UnlockAttempt("bad") // 门内尝试 → E_WAIT，不计数
	if r.Code != CodeWait {
		t.Fatalf("gated attempt code = %s", r.Code)
	}
	if _, fc := e.State(); fc != 3 {
		t.Fatalf("gated attempt must not count, fc=%d", fc)
	}
	f.clock.advance(31 * time.Second)
	r = e.UnlockAttempt("bad") // 第 4 次 → 120 秒门
	if r.FailCount != 4 || r.WaitSec < 119 || r.WaitSec > 121 {
		t.Fatalf("attempt 4 should gate 120s: %+v", r)
	}
	f.clock.advance(121 * time.Second)
	r = e.UnlockAttempt("bad") // 第 5 次 → 重启
	if !r.Reboot || r.Code != CodeRebooting {
		t.Fatalf("attempt 5 should reboot: %+v", r)
	}
	// 模拟重启：新引擎读到 marker → 清零、保持 Locked、密码仍有效
	e2 := f.engine(t)
	if st, fc := e2.State(); st != StateLocked || fc != 0 {
		t.Fatalf("after fail-limit reboot: state=%s fc=%d", st, fc)
	}
	if r := e2.UnlockAttempt(testPw); !r.OK {
		t.Fatalf("password must survive fail-limit reboot: %+v", r)
	}
}

// 3) 普通重启（无 marker）计数保留——防拔电清零绕过。
func TestOrdinaryRestartKeepsCount(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.Arm(testPw, "local", "local")
	_ = e.UnlockAttempt("bad")
	_ = e.UnlockAttempt("bad")
	e2 := f.engine(t)
	if _, fc := e2.State(); fc != 2 {
		t.Fatalf("ordinary restart must keep count, fc=%d", fc)
	}
}

// 4) 找回链一的四种结局与计数口径。
type fakeVerifier struct {
	kind VerifyKind
	user string
}

func (v fakeVerifier) VerifyLogin(u, p string) (VerifyKind, string) { return v.kind, v.user }

func TestRecoverPaths(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.Arm("old-pw", "local", "local")

	// 服务器不可达：不计数
	r := e.RecoverReset("owner@example.com", "x", "new-pw", fakeVerifier{VerifyUnreachable, ""})
	if r.Code != CodeServerUnreachable {
		t.Fatalf("unreachable code = %s", r.Code)
	}
	if _, fc := e.State(); fc != 0 {
		t.Fatalf("unreachable must not count, fc=%d", fc)
	}
	// 密码错：计数 +1
	r = e.RecoverReset("owner@example.com", "x", "new-pw", fakeVerifier{VerifyBadCredentials, ""})
	if r.Code != CodeBadCredentials {
		t.Fatalf("badcred code = %s", r.Code)
	}
	if _, fc := e.State(); fc != 1 {
		t.Fatalf("badcred must count, fc=%d", fc)
	}
	// 验真但非机主：计数 +1、E_NOT_OWNER
	r = e.RecoverReset("friend@example.com", "x", "new-pw", fakeVerifier{VerifyOK, "friend@example.com"})
	if r.Code != CodeNotOwner {
		t.Fatalf("not-owner code = %s", r.Code)
	}
	if _, fc := e.State(); fc != 2 {
		t.Fatalf("not-owner must count, fc=%d", fc)
	}
	// 机主本人：重设成功、保持 Locked、计数清零、新密码可解、旧密码失效
	r = e.RecoverReset("owner@example.com", "loginpw", "new-pw", fakeVerifier{VerifyOK, "Owner@Example.com"})
	if !r.OK {
		t.Fatalf("owner recover: %+v", r)
	}
	if st, fc := e.State(); st != StateLocked || fc != 0 {
		t.Fatalf("after recover: state=%s fc=%d", st, fc)
	}
	if r := e.UnlockAttempt("old-pw"); r.OK {
		t.Fatal("old password must be dead after reset")
	}
	if r := e.UnlockAttempt("new-pw"); !r.OK {
		t.Fatalf("new password must unlock: %+v", r)
	}
}

// 5) 信封全链：签名/时效/重放/密文/人工审核变体。
func TestEnvelopeFlow(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	dispPub, dispPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devKey, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	mkEnv := func(op, pw string, review *ReviewInfo, ttl time.Duration) *Envelope {
		env := &Envelope{
			V: 1, ID: "env-" + op + "-" + randSuffix(), Op: op, NodeID: f.cfg.NodeID,
			By: "owner@example.com", Review: review,
			IssuedAt:  f.clock.now(),
			ExpiresAt: f.clock.now().Add(ttl),
			Nonce:     "n-once",
		}
		if pw != "" {
			enc, err := EncryptPassword(&devKey.Priv.PublicKey, pw)
			if err != nil {
				t.Fatal(err)
			}
			env.PwEnc = enc
		}
		if err := env.Sign(dispPriv); err != nil {
			t.Fatal(err)
		}
		return env
	}

	arm := mkEnv("arm", "env-pw-1", nil, 10*time.Minute)
	// 信封里不许有明文密码
	rawEnv, _ := json.Marshal(arm)
	if strings.Contains(string(rawEnv), "env-pw-1") {
		t.Fatal("envelope leaks plaintext password")
	}
	if r := e.ProcessEnvelope(arm, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("arm envelope: %+v", r)
	}
	// 篡改 By 后签名失效 → 拒、不计数、状态不变
	tampered := mkEnv("reset", "env-pw-2", nil, 10*time.Minute)
	tampered.By = "attacker@example.com"
	if r := e.ProcessEnvelope(tampered, devKey.Priv, dispPub); r.Code != CodeEnvelopeInvalid {
		t.Fatalf("tampered code = %s", r.Code)
	}
	if _, fc := e.State(); fc != 0 {
		t.Fatalf("bad envelope must not count, fc=%d", fc)
	}
	// 过期 → E_ENVELOPE_EXPIRED
	expired := mkEnv("reset", "env-pw-2", nil, -time.Minute)
	if r := e.ProcessEnvelope(expired, devKey.Priv, dispPub); r.Code != CodeEnvelopeExpired {
		t.Fatalf("expired code = %s", r.Code)
	}
	// 人工审核 reset（带 review）→ 成功且审计含 manual-reset 与审核人
	rev := mkEnv("reset", "env-pw-2", &ReviewInfo{Reviewer: "admin@example.com", At: f.clock.now()}, 30*time.Minute)
	if r := e.ProcessEnvelope(rev, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("manual reset: %+v", r)
	}
	audit := f.auditText(t)
	if !strings.Contains(audit, `"manual-reset"`) || !strings.Contains(audit, "admin@example.com") {
		t.Fatal("audit must record manual-reset with reviewer")
	}
	// 重放同一个 reset 信封 → E_ENVELOPE_REPLAY
	if r := e.ProcessEnvelope(rev, devKey.Priv, dispPub); r.Code != CodeEnvelopeReplay {
		t.Fatalf("replay code = %s", r.Code)
	}
	// 新密码可解锁
	if r := e.UnlockAttempt("env-pw-2"); !r.OK {
		t.Fatalf("unlock with reset password: %+v", r)
	}
	// disarm 信封：先重新上锁再关
	_ = e.Arm("tmp-pw", "local", "local")
	dis := mkEnv("disarm", "", nil, 30*time.Minute)
	if r := e.ProcessEnvelope(dis, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("disarm envelope: %+v", r)
	}
	if st, _ := e.State(); st != StateOff {
		t.Fatalf("after disarm state = %s", st)
	}
}

// 6) 强拆计数：Locked 计数、Off 不计数；与输错合并满 5 触发重启。
func TestTamperMergedCounter(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.TamperDetected("ui-killed") // Off 态
	if _, fc := e.State(); fc != 0 {
		t.Fatalf("off-state tamper must not count, fc=%d", fc)
	}
	_ = e.Arm(testPw, "local", "local")
	_ = e.UnlockAttempt("bad") // 1
	_ = e.UnlockAttempt("bad") // 2
	_ = e.TamperDetected("ui-killed") // 3 → 进等待门
	if _, fc := e.State(); fc != 3 {
		t.Fatalf("merged count fc=%d", fc)
	}
	f.clock.advance(31 * time.Second)
	_ = e.TamperDetected("ui-killed") // 4
	f.clock.advance(121 * time.Second)
	r := e.TamperDetected("ui-killed") // 5 → 重启
	if !r.Reboot {
		t.Fatalf("5th merged failure must reboot: %+v", r)
	}
}

// 7) status 快照零秘密断言。
func TestStatusSnapshotHasNoSecrets(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.Arm(testPw, "local", "local")
	snap := e.Snapshot()
	raw, _ := json.Marshal(snap)
	s := string(raw)
	for _, bad := range []string{testPw, "argon2", "pwHash", "PwHash"} {
		if strings.Contains(s, bad) {
			t.Fatalf("status snapshot leaks %q", bad)
		}
	}
	if snap.State != StateLocked || snap.OwnerUsername != f.cfg.OwnerUsername {
		t.Fatalf("snapshot fields wrong: %+v", snap)
	}
}

// 8) 持久化损坏：有 .bak 走备份恢复＋计数+1；双坏走故障态且可被信封 reset 治愈。
func TestCorruptionRecovery(t *testing.T) {
	f := newFixture(t)
	e := f.engine(t)
	_ = e.Arm(testPw, "local", "local") // save1（无 bak）
	_ = e.UnlockAttempt("bad")         // save2（bak=save1: Locked, fc=0）
	// 写坏主文件
	if err := os.WriteFile(filepath.Join(f.dir, "state.dat"), []byte("garbage!!!"), 0o600); err != nil {
		t.Fatal(err)
	}
	e2 := f.engine(t)
	if st, fc := e2.State(); st != StateLocked || fc != 1 {
		t.Fatalf("backup recovery: state=%s fc=%d (want Locked/1)", st, fc)
	}
	// 双坏
	_ = os.WriteFile(filepath.Join(f.dir, "state.dat"), []byte("garbage"), 0o600)
	_ = os.WriteFile(filepath.Join(f.dir, "state.dat.bak"), []byte("garbage"), 0o600)
	e3 := f.engine(t)
	if e3.Fault() != "state-corrupt" {
		t.Fatalf("dual corruption fault = %q", e3.Fault())
	}
	if r := e3.UnlockAttempt(testPw); r.Code != CodeNoPasswordSet {
		t.Fatalf("fault-state unlock code = %s", r.Code)
	}
	// 信封 reset 治愈故障态
	dispPub, dispPriv, _ := ed25519.GenerateKey(rand.Reader)
	devKey, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	enc, _ := EncryptPassword(&devKey.Priv.PublicKey, "healed-pw")
	env := &Envelope{
		V: 1, ID: "heal-1", Op: "reset", NodeID: f.cfg.NodeID, By: "owner@example.com",
		IssuedAt: f.clock.now(), ExpiresAt: f.clock.now().Add(10 * time.Minute), PwEnc: enc, Nonce: "n",
	}
	_ = env.Sign(dispPriv)
	if r := e3.ProcessEnvelope(env, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("heal reset: %+v", r)
	}
	if e3.Fault() != "" {
		t.Fatalf("fault must clear after reset, got %q", e3.Fault())
	}
	if r := e3.UnlockAttempt("healed-pw"); !r.OK {
		t.Fatalf("healed password must unlock: %+v", r)
	}
}

// 9) 审计秘密拦截：字段名疑似秘密的一律不落盘。
func TestAuditDropsSecretFields(t *testing.T) {
	f := newFixture(t)
	a := NewAuditLog(filepath.Join(f.dir, "audit.log"))
	a.Write("test-event", map[string]any{"password": "do-not-log", "count": 3})
	text := f.auditText(t)
	if strings.Contains(text, "do-not-log") {
		t.Fatal("audit wrote a password field")
	}
	if !strings.Contains(text, `"count":3`) {
		t.Fatal("audit lost the legitimate field")
	}
}

// 10) 设备密钥跨进程稳定 + 加解密往返。
func TestDeviceKeyStability(t *testing.T) {
	f := newFixture(t)
	k1, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	k2, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	p1, _ := k1.PublicKeyPEM()
	p2, _ := k2.PublicKeyPEM()
	if p1 != p2 {
		t.Fatal("device key must be stable across loads")
	}
	pub, err := ParsePublicKeyPEM(p1)
	if err != nil {
		t.Fatal(err)
	}
	enc, err := EncryptPassword(pub, "roundtrip-pw")
	if err != nil {
		t.Fatal(err)
	}
	env := &Envelope{PwEnc: enc}
	dec, err := env.DecryptPassword(k2.Priv)
	if err != nil || dec != "roundtrip-pw" {
		t.Fatalf("decrypt roundtrip: %q %v", dec, err)
	}
}

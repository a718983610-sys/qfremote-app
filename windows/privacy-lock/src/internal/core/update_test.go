package core

import (
	"crypto/ed25519"
	"crypto/rand"
	"strings"
	"testing"
	"time"
)

// —— update op 测试脚手架 ——

type fakeUpdater struct {
	called int
	got    UpdateInfo
	err    error
}

func (f *fakeUpdater) ExecuteUpdate(info UpdateInfo) error {
	f.called++
	f.got = info
	return f.err
}

const testSHA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func updateFixture(t *testing.T, curVersion string) (*fixture, *Engine, ed25519.PublicKey, ed25519.PrivateKey, *fakeUpdater) {
	t.Helper()
	f := newFixture(t)
	f.cfg.ComponentVersion = curVersion
	e := f.engine(t)
	dispPub, dispPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devKey, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	_ = devKey
	fu := &fakeUpdater{}
	e.Updater = fu
	return f, e, dispPub, dispPriv, fu
}

func mkUpdateEnv(t *testing.T, f *fixture, priv ed25519.PrivateKey, info *UpdateInfo) *Envelope {
	t.Helper()
	env := &Envelope{
		V: 1, ID: "env-update-" + randSuffix(), Op: "update", NodeID: f.cfg.NodeID,
		By:        "owner@example.com",
		IssuedAt:  f.clock.now(),
		ExpiresAt: f.clock.now().Add(30 * time.Minute),
		Update:    info,
		Nonce:     "n-once",
	}
	if err := env.Sign(priv); err != nil {
		t.Fatal(err)
	}
	return env
}

func goodInfo() *UpdateInfo {
	return &UpdateInfo{Version: "2.0.3", URL: "https://app.qfremote.top:8443/dl/QFLock-Component-v2.0.3.zip", SHA256: testSHA}
}

// 版本比较表。
func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"2.0.3", "2.0.2", 1}, {"2.0.2", "2.0.3", -1}, {"2.0.3", "2.0.3", 0},
		{"2.0.10", "2.0.9", 1}, {"2.1", "2.0.9", 1}, {"3", "2.9.9", 1},
		{"2.0.3", "2.0.3.0", 0},
	}
	for _, c := range cases {
		got, err := CompareVersions(c.a, c.b)
		if err != nil || got != c.want {
			t.Fatalf("CompareVersions(%q,%q) = %d,%v want %d", c.a, c.b, got, err, c.want)
		}
	}
	for _, bad := range []string{"", "2.x.1", "v2.0.3", "2..1", "2.0.3-beta"} {
		if _, err := CompareVersions(bad, "2.0.3"); err == nil {
			t.Fatalf("CompareVersions(%q) must error", bad)
		}
	}
}

// 正常 update：校验全过 → 执行体被调一次且参数逐字一致；审计留痕；重放被拒。
func TestUpdateEnvelopeAccepted(t *testing.T) {
	f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
	devKey, err := LoadOrCreateDeviceKey(f.dir, f.prot)
	if err != nil {
		t.Fatal(err)
	}
	env := mkUpdateEnv(t, f, dispPriv, goodInfo())
	if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("update envelope: %+v", r)
	}
	if fu.called != 1 || fu.got != *goodInfo() {
		t.Fatalf("updater called=%d got=%+v", fu.called, fu.got)
	}
	audit := f.auditText(t)
	if !strings.Contains(audit, `"update-accepted"`) || !strings.Contains(audit, `"2.0.3"`) {
		t.Fatalf("audit missing update-accepted: %s", audit)
	}
	// 同一信封重放 → E_ENVELOPE_REPLAY，执行体不再被调
	if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeEnvelopeReplay {
		t.Fatalf("replay code = %s", r.Code)
	}
	if fu.called != 1 {
		t.Fatalf("replay must not call updater, called=%d", fu.called)
	}
}

// 同版本与低版本：拒绝并留痕，执行体不被调。
func TestUpdateEnvelopeNotNewerRejected(t *testing.T) {
	for _, v := range []string{"2.0.2", "2.0.1", "1.9.9"} {
		f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
		devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
		info := goodInfo()
		info.Version = v
		env := mkUpdateEnv(t, f, dispPriv, info)
		if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeUpdateRejected || r.OK {
			t.Fatalf("version %s: code=%s ok=%v", v, r.Code, r.OK)
		}
		if fu.called != 0 {
			t.Fatalf("version %s must not call updater", v)
		}
		if a := f.auditText(t); !strings.Contains(a, `"update-rejected"`) || !strings.Contains(a, `"not-newer"`) {
			t.Fatalf("version %s audit missing not-newer: %s", v, a)
		}
	}
}

// SHA256 字段格式不对：拒绝（下载验签在 updater 侧另测）。
func TestUpdateEnvelopeBadSHARejected(t *testing.T) {
	for _, sha := range []string{"", "xyz", strings.Repeat("a", 63), strings.Repeat("g", 64)} {
		f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
		devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
		info := goodInfo()
		info.SHA256 = sha
		env := mkUpdateEnv(t, f, dispPriv, info)
		if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeUpdateRejected {
			t.Fatalf("sha %q: code=%s", sha, r.Code)
		}
		if fu.called != 0 {
			t.Fatalf("sha %q must not call updater", sha)
		}
		if a := f.auditText(t); !strings.Contains(a, `"bad-sha256"`) {
			t.Fatalf("sha %q audit missing bad-sha256", sha)
		}
	}
}

// URL 白名单：非自家来源一律拒绝；自家直连与本站 /dl/ 放行。
func TestUpdateEnvelopeURLWhitelist(t *testing.T) {
	bad := []string{
		"https://54.248.9.192:8443/dl/QFLock-Component-v2.0.3.zip", // 旧地址
		"http://54.248.9.192:8443/QFLock-Component-v2.0.3.zip", // 非 https
		"https://evil.example.com/QFLock-Component-v2.0.3.zip", // 外部主机
		"https://54.248.9.192/QFLock-Component-v2.0.3.zip",     // 端口不对（443）
		"https://54.248.9.192:8443@evil.com/x.zip",             // userinfo 伪装
		"https://user@54.248.9.192:8443/x.zip",                 // 带 userinfo
		"https://127.0.0.1:9999/dl/x.zip",                      // /dl/ 但主机端口不符登记
		"https://127.0.0.1/other/x.zip",                        // 登记主机但不在 /dl/
		"ftp://54.248.9.192:8443/x.zip",
		"",
	}
	for _, u := range bad {
		f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
		devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
		info := goodInfo()
		info.URL = u
		env := mkUpdateEnv(t, f, dispPriv, info)
		if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeUpdateRejected {
			t.Fatalf("url %q: code=%s", u, r.Code)
		}
		if fu.called != 0 {
			t.Fatalf("url %q must not call updater", u)
		}
		if a := f.auditText(t); !strings.Contains(a, `"url-not-allowed"`) {
			t.Fatalf("url %q audit missing url-not-allowed", u)
		}
	}
	// fixture 的登记服务器是 127.0.0.1:443 → /dl/ 路径放行
	f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
	devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
	info := goodInfo()
	info.URL = "https://127.0.0.1/dl/QFLock-Component-v2.0.3.zip"
	env := mkUpdateEnv(t, f, dispPriv, info)
	if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); !r.OK {
		t.Fatalf("cfg /dl/ url must pass: %+v", r)
	}
	if fu.called != 1 {
		t.Fatalf("cfg /dl/ url must call updater once, got %d", fu.called)
	}
}

// update 载荷在签名域内：签名后改 URL → 验签失败（E_ENVELOPE_INVALID）。
func TestUpdateEnvelopeTamperBreaksSignature(t *testing.T) {
	f, e, dispPub, dispPriv, fu := updateFixture(t, "2.0.2")
	devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
	env := mkUpdateEnv(t, f, dispPriv, goodInfo())
	env.Update.URL = "https://54.248.9.192:8443/evil.zip"
	if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeEnvelopeInvalid {
		t.Fatalf("tampered code = %s", r.Code)
	}
	if fu.called != 0 {
		t.Fatal("tampered envelope must not call updater")
	}
}

// 签名字节布局钉死：JS 桥 lock-envelope.js 的 signingBytes 必须与
// 这里逐字一致（那边的 test-lock-envelope.js 用同一字面量断言）。
func TestUpdateSigningBytesLayout(t *testing.T) {
	env := &Envelope{
		V: 1, ID: "env-fixed", Op: "update", NodeID: "node//x", By: "owner@example.com",
		IssuedAt:  time.Date(2026, 10, 26, 0, 0, 0, 0, time.UTC),
		ExpiresAt: time.Date(2026, 10, 26, 0, 30, 0, 0, time.UTC),
		Update:    &UpdateInfo{Version: "2.0.3", URL: "https://54.248.9.192:8443/dl/x.zip", SHA256: testSHA},
		Nonce:     "bm9uY2U=",
	}
	b, err := env.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	want := `{"v":1,"id":"env-fixed","op":"update","nodeId":"node//x","by":"owner@example.com","issuedAt":"2026-10-26T00:00:00Z","expiresAt":"2026-10-26T00:30:00Z","update":{"version":"2.0.3","url":"https://54.248.9.192:8443/dl/x.zip","sha256":"` + testSHA + `"},"nonce":"bm9uY2U="}`
	if string(b) != want {
		t.Fatalf("signing bytes:\n got %s\nwant %s", b, want)
	}
	// 旧三 op 的签名字节不得因新增字段而变化（omitempty 保证）。
	arm := &Envelope{
		V: 1, ID: "env-fixed", Op: "arm", NodeID: "node//x", By: "owner@example.com",
		IssuedAt: env.IssuedAt, ExpiresAt: env.ExpiresAt, PwEnc: "AA==", Nonce: "bm9uY2U=",
	}
	b2, _ := arm.SigningBytes()
	want2 := `{"v":1,"id":"env-fixed","op":"arm","nodeId":"node//x","by":"owner@example.com","issuedAt":"2026-10-26T00:00:00Z","expiresAt":"2026-10-26T00:30:00Z","pwEnc":"AA==","nonce":"bm9uY2U="}`
	if string(b2) != want2 {
		t.Fatalf("arm signing bytes changed:\n got %s\nwant %s", b2, want2)
	}
}

// 无执行体装配（旧装机/实验室未注入）→ 明确拒绝，不假成功。
func TestUpdateEnvelopeNoUpdater(t *testing.T) {
	f := newFixture(t)
	f.cfg.ComponentVersion = "2.0.2"
	e := f.engine(t)
	dispPub, dispPriv, _ := ed25519.GenerateKey(rand.Reader)
	devKey, _ := LoadOrCreateDeviceKey(f.dir, f.prot)
	env := mkUpdateEnv(t, f, dispPriv, goodInfo())
	if r := e.ProcessEnvelope(env, devKey.Priv, dispPub); r.Code != CodeUpdateRejected {
		t.Fatalf("no-updater code = %s", r.Code)
	}
	if a := f.auditText(t); !strings.Contains(a, `"no-updater"`) {
		t.Fatalf("audit missing no-updater: %s", a)
	}
}

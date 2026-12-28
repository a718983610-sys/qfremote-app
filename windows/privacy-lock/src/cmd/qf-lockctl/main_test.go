package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"qfremote/qflock/internal/core"
)

var ctlBin string

func buildCtl(t *testing.T) string {
	t.Helper()
	if ctlBin != "" {
		return ctlBin
	}
	bin := filepath.Join(t.TempDir(), "qf-lockctl")
	cmd := exec.Command("go", "build", "-o", bin, ".")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build ctl: %v\n%s", err, out)
	}
	ctlBin = bin
	return bin
}

type runResult struct {
	stdout string
	code   int
}

func runCtl(t *testing.T, data string, args ...string) runResult {
	t.Helper()
	full := append([]string{"--standalone", "--data", data}, args...)
	cmd := exec.Command(buildCtl(t), full...)
	cmd.Env = append(os.Environ(), "QFLOCK_LAB=1")
	out, err := cmd.Output()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			t.Fatalf("run ctl %v: %v", args, err)
		}
	}
	return runResult{stdout: string(out), code: code}
}

func TestCtlEndToEnd(t *testing.T) {
	data := t.TempDir()
	cfg := core.DeviceConfig{
		NodeID: "node//test-1", OwnerUsername: "owner@example.com",
		ComponentVersion: "2.0.0-test",
	}
	raw, _ := json.Marshal(cfg)
	if err := os.WriteFile(filepath.Join(data, "device.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}

	// 初始状态 Off
	r := runCtl(t, data, "status")
	if !strings.Contains(r.stdout, `"state": "Off"`) {
		t.Fatalf("initial status: %s", r.stdout)
	}
	// apply 一次（空 inbox）：生成设备密钥并把公钥写进 status.json
	r = runCtl(t, data, "apply")
	if !strings.Contains(r.stdout, "inbox empty") {
		t.Fatalf("apply empty: %s", r.stdout)
	}
	// 上锁（本机实验室路径）
	r = runCtl(t, data, "--password", "pw-one", "arm")
	if r.code != 0 || !strings.Contains(r.stdout, core.CodeOK) {
		t.Fatalf("arm: code=%d out=%s", r.code, r.stdout)
	}
	r = runCtl(t, data, "status")
	if !strings.Contains(r.stdout, `"state": "Locked"`) {
		t.Fatalf("locked status: %s", r.stdout)
	}
	// 输错一次
	r = runCtl(t, data, "--password", "nope", "unlock")
	if r.code != 2 || !strings.Contains(r.stdout, core.CodeBadPassword) {
		t.Fatalf("wrong unlock: code=%d out=%s", r.code, r.stdout)
	}
	// —— 信封 reset：从 status.json 取设备公钥 ——
	statusRaw, err := os.ReadFile(filepath.Join(data, "status.json"))
	if err != nil {
		t.Fatal(err)
	}
	var snap core.StatusSnapshot
	if err := json.Unmarshal(statusRaw, &snap); err != nil {
		t.Fatal(err)
	}
	devPub, err := core.ParsePublicKeyPEM(snap.DevicePublicKey)
	if err != nil {
		t.Fatalf("device pubkey from status.json: %v", err)
	}
	dispPub, dispPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(data, "dispatcher-pubkey.txt"),
		[]byte(base64.StdEncoding.EncodeToString(dispPub)), 0o644); err != nil {
		t.Fatal(err)
	}
	enc, err := core.EncryptPassword(devPub, "pw-two")
	if err != nil {
		t.Fatal(err)
	}
	env := &core.Envelope{
		V: 1, ID: "ctl-e2e-reset-1", Op: "reset", NodeID: cfg.NodeID,
		By: "owner@example.com", IssuedAt: time.Now(), ExpiresAt: time.Now().Add(10 * time.Minute),
		PwEnc: enc, Nonce: "e2e",
	}
	if err := env.Sign(dispPriv); err != nil {
		t.Fatal(err)
	}
	envRaw, _ := json.Marshal(env)
	inbox := filepath.Join(data, "inbox")
	_ = os.MkdirAll(inbox, 0o755)
	if err := os.WriteFile(filepath.Join(inbox, "env-1.json"), envRaw, 0o644); err != nil {
		t.Fatal(err)
	}
	r = runCtl(t, data, "apply")
	if r.code != 0 || !strings.Contains(r.stdout, core.CodeOK) {
		t.Fatalf("apply reset: code=%d out=%s", r.code, r.stdout)
	}
	// 旧密码已失效、新密码可解锁
	r = runCtl(t, data, "--password", "pw-one", "unlock")
	if !strings.Contains(r.stdout, core.CodeBadPassword) {
		t.Fatalf("old pw must fail after reset: %s", r.stdout)
	}
	r = runCtl(t, data, "--password", "pw-two", "unlock")
	if r.code != 0 || !strings.Contains(r.stdout, core.CodeOK) {
		t.Fatalf("new pw unlock: code=%d out=%s", r.code, r.stdout)
	}
	r = runCtl(t, data, "status")
	if !strings.Contains(r.stdout, `"state": "Off"`) {
		t.Fatalf("final status: %s", r.stdout)
	}
	// 全程审计不得出现任何明文密码
	audit, _ := os.ReadFile(filepath.Join(data, "audit.log"))
	for _, pw := range []string{"pw-one", "pw-two", "nope"} {
		if strings.Contains(string(audit), pw) {
			t.Fatalf("audit leaks password %q", pw)
		}
	}
}

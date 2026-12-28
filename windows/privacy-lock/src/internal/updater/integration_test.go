//go:build !windows

package updater

import (
	"crypto/ed25519"
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"qfremote/qflock/internal/core"
)

// TestEnvelopeToUpdaterEndToEnd 是信封层与执行体的真集成：
// 一只签名 update 信封经 Engine.ProcessEnvelope 全校验后驱动真
// Updater 完成下载/验 SHA/解包/写 job/拉起更新进程（/bin/true 替身）。
func TestEnvelopeToUpdaterEndToEnd(t *testing.T) {
	r := newRig(t, buildPkgZip(t, nil))
	dataDir := r.dataDir
	prot, err := core.NewLabProtector(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	audit := core.NewAuditLog(filepath.Join(dataDir, "audit.log"))
	host, port := hostPort(t, r.srv.URL)
	cfg := core.DeviceConfig{
		NodeID: "node//lab-1", OwnerUsername: "owner@example.com",
		ServerHost: host, ServerPort: port, ComponentVersion: "2.0.2",
	}
	eng, err := core.NewEngine(core.NewStore(dataDir, prot), audit, cfg)
	if err != nil {
		t.Fatal(err)
	}
	eng.Updater = r.u
	devKey, err := core.LoadOrCreateDeviceKey(dataDir, prot)
	if err != nil {
		t.Fatal(err)
	}
	dispPub, dispPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	env := &core.Envelope{
		V: 1, ID: "env-e2e-1", Op: "update", NodeID: cfg.NodeID, By: "owner@example.com",
		IssuedAt:  time.Now().UTC(),
		ExpiresAt: time.Now().UTC().Add(30 * time.Minute),
		Update:    &core.UpdateInfo{Version: "9.9.9", URL: r.srv.URL + "/dl/pkg.zip", SHA256: r.sha},
		Nonce:     "e2e",
	}
	if err := env.Sign(dispPriv); err != nil {
		t.Fatal(err)
	}
	res := eng.ProcessEnvelope(env, devKey.Priv, dispPub)
	if !res.OK {
		t.Fatalf("ProcessEnvelope(update) = %+v", res)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "update-work", "job.json")); err != nil {
		t.Fatalf("job.json missing after accepted update: %v", err)
	}
	raw, _ := os.ReadFile(filepath.Join(dataDir, "audit.log"))
	for _, ev := range []string{`"update-accepted"`, `"update-downloaded"`, `"update-launched"`} {
		if !strings.Contains(string(raw), ev) {
			t.Fatalf("audit missing %s: %s", ev, raw)
		}
	}
}

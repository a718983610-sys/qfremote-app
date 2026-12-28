package core

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestOnChangeCallbackNoDeadlock 是 ctl E2E 实测逮到的死锁的回归测试：
// 宿主把 OnChange 设为「回调里再取状态快照」（生产 svc/ctl 的真实用法）。
// 若引擎在持锁时触发回调，快照抢同一把锁会自死锁，本测试会超时失败。
func TestOnChangeCallbackNoDeadlock(t *testing.T) {
	f := newFixture(t)
	dir := filepath.Join(t.TempDir(), "chg")
	_ = os.MkdirAll(dir, 0o755)
	audit := NewAuditLog(filepath.Join(dir, "audit.log"))
	eng, err := NewEngine(NewStore(dir, f.prot), audit, f.cfg)
	if err != nil {
		t.Fatal(err)
	}
	fired := 0
	eng.OnChange = func() {
		_ = eng.Snapshot() // 生产回调正是这样取快照写 status.json
		fired++
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		if r := eng.Arm("pw-x", "local", "cb-1"); !r.OK {
			t.Errorf("arm: %+v", r)
		}
		if r := eng.UnlockAttempt("bad"); r.Code != CodeBadPassword {
			t.Errorf("wrong unlock: %+v", r)
		}
		if r := eng.UnlockAttempt("pw-x"); !r.OK {
			t.Errorf("unlock: %+v", r)
		}
	}()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("deadlock: OnChange callback re-entering Snapshot hung the engine")
	}
	if fired == 0 {
		t.Fatal("OnChange never fired")
	}
}

package core

import (
	"bufio"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"
)

// AuditEvent 是审计日志的一行。字段白名单制：只允许事件名与非敏感
// 元数据（次数、下令账号、信封 id）。任何疑似秘密的键会被 Write 拒绝。
type AuditEvent struct {
	Ts     time.Time      `json:"ts"`
	Ev     string         `json:"ev"`
	Fields map[string]any `json:"fields,omitempty"`
}

// AuditLog 追加写 JSONL。服务与 ctl 共用同一实现；文件位于数据目录，
// ACL 仅 SYSTEM＋管理员（安装脚本负责）。
type AuditLog struct {
	mu   sync.Mutex
	path string
	now  func() time.Time
}

func NewAuditLog(path string) *AuditLog {
	return &AuditLog{path: path, now: time.Now}
}

func (a *AuditLog) SetClock(f func() time.Time) { a.now = f }

// forbiddenKey 拦截误把秘密写进审计的调用：键名含 password/hash/pw/
// secret/token 的一律丢弃该字段（宁可少记，不可泄密）。
func forbiddenKey(k string) bool {
	l := strings.ToLower(k)
	for _, s := range []string{"password", "passwd", "hash", "secret", "token", "pw"} {
		if strings.Contains(l, s) {
			return true
		}
	}
	return false
}

func (a *AuditLog) Write(ev string, fields map[string]any) {
	clean := make(map[string]any, len(fields))
	for k, v := range fields {
		if forbiddenKey(k) {
			continue
		}
		clean[k] = v
	}
	rec := AuditEvent{Ts: a.now().UTC(), Ev: ev, Fields: clean}
	line, err := json.Marshal(rec)
	if err != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}

// Tail 读最后 n 条审计（status.json 的 lastEvents 用）。
func (a *AuditLog) Tail(n int) []AuditEvent {
	a.mu.Lock()
	defer a.mu.Unlock()
	f, err := os.Open(a.path)
	if err != nil {
		return nil
	}
	defer f.Close()
	var all []AuditEvent
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		var ev AuditEvent
		if json.Unmarshal(sc.Bytes(), &ev) == nil && ev.Ev != "" {
			all = append(all, ev)
		}
	}
	if len(all) > n {
		all = all[len(all)-n:]
	}
	return all
}

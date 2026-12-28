package core

import (
	"strings"
	"sync"
	"time"
)

// 错误码（WORKORDER §7），控制端按码显示文案。
const (
	CodeOK                = "E_OK"
	CodeBadPassword       = "E_BAD_PASSWORD"
	CodeWait              = "E_WAIT"
	CodeRebooting         = "E_REBOOTING"
	CodeNotOwner          = "E_NOT_OWNER"
	CodeBadCredentials    = "E_BAD_CREDENTIALS"
	CodeServerUnreachable = "E_SERVER_UNREACHABLE"
	CodeEnvelopeInvalid   = "E_ENVELOPE_INVALID"
	CodeEnvelopeExpired   = "E_ENVELOPE_EXPIRED"
	CodeEnvelopeReplay    = "E_ENVELOPE_REPLAY"
	CodeAlreadyInState    = "E_ALREADY_IN_STATE"
	CodeNoPasswordSet     = "E_NO_PASSWORD_SET"
	CodePipeDown          = "E_PIPE_DOWN"
	CodeNotElevated       = "E_NOT_ELEVATED"
	CodeUpdateRejected    = "E_UPDATE_REJECTED" // update 信封校验不过（版本/地址/指纹格式）
	CodeUpdateFailed      = "E_UPDATE_FAILED"   // update 已受理但执行体启动失败
)

// Result 是一次状态机操作的结果。Reboot=true 表示宿主必须在
// 结果返回后执行系统重启（状态已先行落盘，WORKORDER T8）。
type Result struct {
	Code      string `json:"code"`
	OK        bool   `json:"ok"`
	WaitSec   int    `json:"waitSec,omitempty"`
	Remaining int    `json:"remaining,omitempty"`
	FailCount int    `json:"failCount"`
	Reboot    bool   `json:"reboot,omitempty"`
}

// DeviceConfig 是安装清单 device.json 的内存形态。
type DeviceConfig struct {
	NodeID           string `json:"nodeId"`
	OwnerUsername    string `json:"ownerUsername"`
	ServerHost       string `json:"serverHost"`
	ServerPort       int    `json:"serverPort"`
	ComponentVersion string `json:"componentVersion"`
}

// Engine 是状态机本体。宿主（Windows 服务）持有它并负责：
// 执行 Reboot、刷新 status.json、按 Snapshot 显隐 UI。
type Engine struct {
	mu    sync.Mutex
	store *Store
	audit *AuditLog
	cfg   DeviceConfig
	st    *PersistedState
	now   func() time.Time

	captureExclusion string // 宿主回报：active / failed-degraded / unknown
	devicePubPEM     string // 宿主在加载设备密钥后注入（进 status.json）
	dirty            bool   // save 后置位；由公开方法在解锁后经 fireChange 消费
	OnChange         func() // 状态变更回调（宿主刷新 status.json/UI）；永不在持锁时触发

	// Updater 是组件自更新的执行体（宿主注入；nil 表示本机未装配
	// 更新通道，update 信封一律拒绝）。core 只做信封层校验
	// （签名/版本门/地址白名单/指纹格式），下载与自替换在执行体内。
	Updater UpdateExecutor
}

// NewEngine 加载状态并完成开机恢复（T9/T10/T12）。
func NewEngine(store *Store, audit *AuditLog, cfg DeviceConfig) (*Engine, error) {
	e := &Engine{store: store, audit: audit, cfg: cfg, now: time.Now, captureExclusion: "unknown"}
	lr, err := store.Load()
	if err != nil {
		return nil, err
	}
	e.st = lr.State
	switch {
	case lr.CorruptFault:
		e.audit.Write("state-corrupt", map[string]any{"recovered": "locked-nohash"})
		_ = e.save()
	case lr.FromBackup:
		e.st.FailCount++
		e.audit.Write("state-tamper", map[string]any{"recovered": "backup", "count": e.st.FailCount})
		_ = e.save()
	}
	if e.st.BootMarker == bootMarkerFailLimit {
		e.st.FailCount = 0
		e.st.LockoutUntil = nil
		e.st.BootMarker = ""
		e.audit.Write("boot-recovered", map[string]any{"marker": bootMarkerFailLimit})
		_ = e.save()
	}
	e.audit.Write("service-start", map[string]any{"state": string(e.st.State), "fresh": lr.Fresh})
	e.dirty = false // 构造期落盘不算「变更」：宿主 setup 时会自行写一次 status
	return e, nil
}

func (e *Engine) SetClock(f func() time.Time) {
	e.now = f
	e.audit.SetClock(f)
}

func (e *Engine) SetCaptureExclusion(s string) { e.mu.Lock(); e.captureExclusion = s; e.mu.Unlock() }
func (e *Engine) SetDevicePublicKeyPEM(pem string) {
	e.mu.Lock()
	e.devicePubPEM = pem
	e.mu.Unlock()
}

// save 只落盘并置脏标志，绝不在持锁状态下直接调 OnChange：
// 宿主回调要取状态快照（再抢 e.mu），持锁回调会自死锁（E2E 实测逮到过）。
func (e *Engine) save() error {
	if err := e.store.Save(e.st); err != nil {
		return err
	}
	e.dirty = true
	return nil
}

// fireChange 在不持锁时消费脏标志并触发宿主回调。
// 公开变更方法用 defer 顺序安排它在解锁之后运行（见各方法）。
func (e *Engine) fireChange() {
	e.mu.Lock()
	d := e.dirty
	e.dirty = false
	cb := e.OnChange
	e.mu.Unlock()
	if d && cb != nil {
		cb()
	}
}

func (e *Engine) result(code string, ok bool) Result {
	return Result{Code: code, OK: ok, FailCount: e.st.FailCount}
}

// waitGate 返回当前是否处于递增等待中及剩余秒数。
func (e *Engine) waitGate() (bool, int) {
	if e.st.LockoutUntil == nil {
		return false, 0
	}
	now := e.now()
	if now.Before(*e.st.LockoutUntil) {
		return true, int(e.st.LockoutUntil.Sub(now).Seconds()) + 1
	}
	return false, 0
}

// gateFor 是第 n 次失败后的等待秒数（WORKORDER §4，plan 可进 #13）。
func gateFor(failCount int) int {
	switch failCount {
	case 3:
		return 30
	case 4:
		return 120
	}
	return 0
}

// registerFailure 合并计数核心：解锁输错/找回验密失败/可检测强拆共用。
// 满 5 次：先落 marker＋审计，再返回 Reboot=true 让宿主重启（T8）。
func (e *Engine) registerFailure(ev string) Result {
	e.st.FailCount++
	e.audit.Write(ev, map[string]any{"count": e.st.FailCount})
	if e.st.FailCount >= 5 {
		e.st.BootMarker = bootMarkerFailLimit
		e.st.LockoutUntil = nil
		_ = e.save()
		e.audit.Write("fail-limit-reboot", map[string]any{"count": e.st.FailCount})
		r := e.result(CodeRebooting, false)
		r.Reboot = true
		return r
	}
	if g := gateFor(e.st.FailCount); g > 0 {
		until := e.now().Add(time.Duration(g) * time.Second)
		e.st.LockoutUntil = &until
	} else {
		e.st.LockoutUntil = nil
	}
	_ = e.save()
	r := e.result(CodeBadPassword, false)
	r.Remaining = 5 - e.st.FailCount
	if w, sec := e.waitGate(); w {
		r.WaitSec = sec
	}
	return r
}

// clearFailures 解锁/重设成功后的计数归零。
func (e *Engine) clearFailures() {
	e.st.FailCount = 0
	e.st.LockoutUntil = nil
}

// Arm 上锁（T1）。source 记录来源（local / envelope 账号），armID 为信封 id 或 "local"。
func (e *Engine) Arm(newPassword, source, armID string) Result {
	e.mu.Lock()
	defer e.fireChange() // 注册在 Unlock 之前 → 逆序执行时在解锁之后触发回调
	defer e.mu.Unlock()
	if e.st.State == StateLocked {
		return e.result(CodeAlreadyInState, false)
	}
	h, err := HashPassword(newPassword)
	if err != nil {
		return e.result(CodeEnvelopeInvalid, false)
	}
	now := e.now()
	e.st.State = StateLocked
	e.st.PwHash = &h
	e.st.ArmedAt = &now
	e.st.ArmID = armID
	e.st.ArmSource = source
	e.st.Fault = ""
	e.clearFailures()
	_ = e.save()
	e.audit.Write("arm", map[string]any{"by": source, "armId": armID})
	return e.result(CodeOK, true)
}

// Disarm 关锁（T7，远程信封或本机管理员）。
func (e *Engine) Disarm(by string) Result {
	e.mu.Lock()
	defer e.fireChange()
	defer e.mu.Unlock()
	if e.st.State == StateOff {
		return e.result(CodeAlreadyInState, false)
	}
	e.st.State = StateOff
	e.st.PwHash = nil
	e.st.ArmedAt = nil
	e.st.Fault = ""
	e.clearFailures()
	_ = e.save()
	e.audit.Write("disarm", map[string]any{"by": by})
	return e.result(CodeOK, true)
}

// ResetPassword 在 Locked 态换新哈希（T4/T6 共用落点）。
// auditEvent 由调用方按路径给出：recover-reset-ok / remote-reset / manual-reset。
func (e *Engine) ResetPassword(newPassword, auditEvent string, fields map[string]any) Result {
	e.mu.Lock()
	defer e.fireChange()
	defer e.mu.Unlock()
	if e.st.State == StateOff {
		return e.result(CodeAlreadyInState, false)
	}
	h, err := HashPassword(newPassword)
	if err != nil {
		return e.result(CodeEnvelopeInvalid, false)
	}
	e.st.PwHash = &h
	e.st.Fault = ""
	e.clearFailures()
	_ = e.save()
	e.audit.Write(auditEvent, fields)
	return e.result(CodeOK, true)
}

// UnlockAttempt 本地解锁尝试（T2/T3）。
func (e *Engine) UnlockAttempt(password string) Result {
	e.mu.Lock()
	defer e.fireChange()
	defer e.mu.Unlock()
	if e.st.State == StateOff {
		return e.result(CodeAlreadyInState, false)
	}
	if e.st.PwHash == nil {
		return e.result(CodeNoPasswordSet, false)
	}
	if w, sec := e.waitGate(); w {
		r := e.result(CodeWait, false)
		r.WaitSec = sec
		r.Remaining = 5 - e.st.FailCount
		return r
	}
	if VerifyPassword(password, *e.st.PwHash) {
		// T2：解锁成功，密码当场作废——哈希从内存与磁盘一并清除。
		e.st.State = StateOff
		e.st.PwHash = nil
		e.st.ArmedAt = nil
		e.st.Fault = ""
		e.clearFailures()
		_ = e.save()
		e.audit.Write("unlock-ok", nil)
		return e.result(CodeOK, true)
	}
	return e.registerFailure("unlock-fail")
}

// RecoverReset 找回链一（T4/T5）：锁屏上提交账号＋登录密码＋新密码。
// 验密走 LoginVerifier；验真后还必须与登记机主一致（解释性决定，见 WORKORDER §5）。
func (e *Engine) RecoverReset(username, loginPassword, newPassword string, v LoginVerifier) Result {
	defer e.fireChange() // 本方法多次手动开关锁，统一在整体返回后触发
	e.mu.Lock()
	if e.st.State == StateOff {
		e.mu.Unlock()
		return e.result(CodeAlreadyInState, false)
	}
	if w, sec := e.waitGate(); w {
		e.mu.Unlock()
		r := e.result(CodeWait, false)
		r.WaitSec = sec
		r.Remaining = 5 - e.st.FailCount
		return r
	}
	e.mu.Unlock()

	kind, authedUser := v.VerifyLogin(username, loginPassword)
	switch kind {
	case VerifyUnreachable:
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeServerUnreachable, false)
	case VerifyBadCredentials:
		e.mu.Lock()
		defer e.mu.Unlock()
		r := e.registerFailure("recover-verify-fail")
		if r.Reboot {
			return r
		}
		r.Code = CodeBadCredentials
		return r
	}
	// VerifyOK：机主核对（大小写不敏感）。
	if !strings.EqualFold(strings.TrimSpace(authedUser), strings.TrimSpace(e.cfg.OwnerUsername)) {
		e.mu.Lock()
		defer e.mu.Unlock()
		r := e.registerFailure("recover-verify-fail")
		if r.Reboot {
			return r
		}
		r.Code = CodeNotOwner
		return r
	}
	return e.ResetPassword(newPassword, "recover-reset-ok", map[string]any{"by": authedUser})
}

// TamperDetected 可检测强拆计入合并计数（WORKORDER §2）。
// kind: "ui-killed"（UI 被杀）/ "state-tamper"。Off 态只记审计不计数。
func (e *Engine) TamperDetected(kind string) Result {
	e.mu.Lock()
	defer e.fireChange()
	defer e.mu.Unlock()
	if e.st.State != StateLocked {
		e.audit.Write("tamper-ignored-off", map[string]any{"kind": kind})
		return e.result(CodeOK, true)
	}
	return e.registerFailure("tamper-" + kind)
}

// State 返回当前状态（宿主/UI 对账用）。
func (e *Engine) State() (LockState, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.st.State, e.st.FailCount
}

// Fault 返回故障标记（如 state-corrupt），无故障为空。
func (e *Engine) Fault() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.st.Fault
}

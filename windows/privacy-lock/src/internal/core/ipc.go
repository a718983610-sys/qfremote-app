package core

// IPCRequest / IPCResponse 是命名管道协议（WORKORDER §8）。
// 服务是唯一持有状态机的一方；UI 与 ctl 都只是客户端。
// 密码字段只在本机管道内传输，任何一端都不许落日志。
type IPCRequest struct {
	T             string `json:"t"` // hello | unlock | recover | apply | status
	Password      string `json:"password,omitempty"`
	Username      string `json:"username,omitempty"`
	LoginPassword string `json:"loginPassword,omitempty"`
	NewPassword   string `json:"newPassword,omitempty"`
	Session       int    `json:"session,omitempty"`
	Pid           int    `json:"pid,omitempty"`
	Affinity      string `json:"affinity,omitempty"` // hello 时 UI 回报的捕获排除结果：active / failed-degraded
}

type IPCResponse struct {
	OK        bool   `json:"ok"`
	Code      string `json:"code"`
	State     string `json:"state"`
	Fault     string `json:"fault,omitempty"`
	FailCount int    `json:"failCount"`
	WaitSec   int    `json:"waitSec,omitempty"`
	Remaining int    `json:"remaining,omitempty"`
	Reboot    bool   `json:"reboot,omitempty"`
}

// HandleIPC 把一条 IPC 请求落到状态机。apply 由宿主在调用前
// 先处理 inbox（信封处理需要设备私钥与调度公钥，不在核心协议内），
// 这里对 apply 只回当前状态。
func (e *Engine) HandleIPC(req IPCRequest, v LoginVerifier) IPCResponse {
	var r Result
	switch req.T {
	case "hello", "status", "apply":
		st, fc := e.State()
		return IPCResponse{OK: true, Code: CodeOK, State: string(st), Fault: e.Fault(), FailCount: fc}
	case "unlock":
		r = e.UnlockAttempt(req.Password)
	case "recover":
		r = e.RecoverReset(req.Username, req.LoginPassword, req.NewPassword, v)
	default:
		st, fc := e.State()
		return IPCResponse{OK: false, Code: CodeEnvelopeInvalid, State: string(st), FailCount: fc}
	}
	st, _ := e.State()
	return IPCResponse{
		OK: r.OK, Code: r.Code, State: string(st),
		FailCount: r.FailCount, WaitSec: r.WaitSec,
		Remaining: r.Remaining, Reboot: r.Reboot,
	}
}

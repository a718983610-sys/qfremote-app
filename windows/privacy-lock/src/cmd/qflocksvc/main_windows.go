//go:build windows

// QFLockService：QFRemote 本机锁的系统服务（LocalSystem，开机自启）。
// 职责只有宿主性的四件：持有 core 状态机、跑命名管道、看门狗拉起
// 会话 UI、处理 inbox 信封与执行「满 5 次」重启。全部规则在
// internal/core，本文件不做任何业务判断。
package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"

	"qfremote/qflock/internal/core"
	"qfremote/qflock/internal/httpsverify"
	"qfremote/qflock/internal/pipewin"
	"qfremote/qflock/internal/updater"
)

const (
	serviceName = "QFLockSvc"
	pipePath    = `\\.\pipe\QFLockSvc`
	// 管道 ACL：SYSTEM/管理员全权，交互登录用户读写。
	// UI 以普通用户身份运行，靠 IU 这一条连管道。
	pipeSDDL = "D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)"
)

type lockService struct {
	dataDir    string
	installDir string
	cfg        core.DeviceConfig
	engine     *core.Engine
	audit      *core.AuditLog
	devKey     *core.DeviceKey
	dispPub    ed25519.PublicKey // 可为 nil（nil 则信封一律拒）
	verifier   core.LoginVerifier

	mu        sync.Mutex
	uiProcs   map[uint32]*uiProc // sessionID -> UI 进程
	uiBackoff map[uint32]time.Time
	rebooting bool
}

type uiProc struct {
	handle    windows.Handle
	pid       uint32
	startedAt time.Time
	helloSeen bool
}

func logLine(format string, a ...any) {
	// 服务无控制台：写数据目录 svc.log（仅宿主级错误，不含任何秘密）。
	msg := fmt.Sprintf(format, a...)
	line := time.Now().UTC().Format(time.RFC3339) + " " + msg + "\n"
	if exe, err := os.Executable(); err == nil {
		_ = exe
	}
	f, err := os.OpenFile(filepath.Join(os.Getenv("ProgramData"), "QFRemote", "Lock", "svc.log"),
		os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		defer f.Close()
		_, _ = f.WriteString(line)
	}
}

func (s *lockService) setup() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	s.installDir = filepath.Dir(exe)
	pd := os.Getenv("ProgramData")
	if pd == "" {
		return errors.New("ProgramData not set")
	}
	s.dataDir = filepath.Join(pd, "QFRemote", "Lock")
	if err := os.MkdirAll(filepath.Join(s.dataDir, "inbox"), 0o755); err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(s.installDir, "device.json"))
	if err != nil {
		return fmt.Errorf("read device.json: %w", err)
	}
	if err := json.Unmarshal(raw, &s.cfg); err != nil {
		return fmt.Errorf("parse device.json: %w", err)
	}
	prot, err := core.NewMachineProtector()
	if err != nil {
		return err
	}
	s.audit = core.NewAuditLog(filepath.Join(s.dataDir, "audit.log"))
	eng, err := core.NewEngine(core.NewStore(s.dataDir, prot), s.audit, s.cfg)
	if err != nil {
		return err
	}
	s.engine = eng
	eng.OnChange = func() { _ = eng.WriteStatusFile(s.dataDir) }
	// 组件自更新执行体（2.0.3 起）：update 信封经 core 校验后走它。
	eng.Updater = updater.New(updater.Config{
		InstallDir: s.installDir, DataDir: s.dataDir,
		ServerHost: s.cfg.ServerHost, ServerPort: s.cfg.ServerPort,
		Audit: func(ev string, fields map[string]any) { s.audit.Write(ev, fields) },
	})
	s.reportPendingUpdateResult()

	dk, err := core.LoadOrCreateDeviceKey(s.dataDir, prot)
	if err != nil {
		return fmt.Errorf("device key: %w", err)
	}
	s.devKey = dk
	if pemStr, err := dk.PublicKeyPEM(); err == nil {
		eng.SetDevicePublicKeyPEM(pemStr)
	}
	if raw, err := os.ReadFile(filepath.Join(s.installDir, "dispatcher-pubkey.txt")); err == nil {
		if key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw))); err == nil && len(key) == 32 {
			s.dispPub = key
		}
	}
	if s.dispPub == nil {
		s.audit.Write("dispatcher-key-missing", nil)
	}
	s.verifier = &httpsverify.Verifier{
		Host: s.cfg.ServerHost, Port: s.cfg.ServerPort, NodeID: s.cfg.NodeID,
	}
	s.uiProcs = map[uint32]*uiProc{}
	s.uiBackoff = map[uint32]time.Time{}
	return eng.WriteStatusFile(s.dataDir)
}

// reportPendingUpdateResult 把上次独立更新进程留下的结果读进审计
// （update-result.json → update-result 审计事件），读完改名归档，
// 避免每次启动重复上报。它在 setup 里、引擎已装配好之后调用。
func (s *lockService) reportPendingUpdateResult() {
	p := filepath.Join(s.dataDir, "update-result.json")
	raw, err := os.ReadFile(p)
	if err != nil {
		return
	}
	var res map[string]any
	if json.Unmarshal(raw, &res) == nil {
		s.audit.Write("update-result", res)
	}
	_ = os.Rename(p, filepath.Join(s.dataDir, "update-result.done.json"))
}

// processInbox 处理 inbox 里的全部信封（与 ctl standalone 同一顺序）。
func (s *lockService) processInbox() {
	inbox := filepath.Join(s.dataDir, "inbox")
	entries, _ := os.ReadDir(inbox)
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		p := filepath.Join(inbox, ent.Name())
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var env core.Envelope
		if err := json.Unmarshal(raw, &env); err != nil {
			s.audit.Write("envelope-rejected", map[string]any{"reason": "bad-json", "file": ent.Name()})
			_ = os.Remove(p)
			continue
		}
		r := s.engine.ProcessEnvelope(&env, s.devKey.Priv, s.dispPub)
		_ = os.Remove(p)
		if r.Reboot {
			s.triggerReboot("envelope")
		}
	}
}

// servePipe 命名管道服务：UI 与 ctl 的唯一入口。
func (s *lockService) servePipe(ctx context.Context) {
	ln, err := pipewin.Listen(pipePath, pipeSDDL)
	if err != nil {
		logLine("pipe listen failed: %v", err)
		return
	}
	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()
	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-ctx.Done():
				return
			default:
				continue
			}
		}
		go s.handlePipeConn(conn)
	}
}

func (s *lockService) handlePipeConn(conn *pipewin.Conn) {
	defer conn.Close()
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	w := bufio.NewWriter(conn)
	for sc.Scan() {
		var req core.IPCRequest
		if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
			continue
		}
		if req.T == "apply" {
			s.processInbox()
		}
		if req.T == "hello" && req.Session >= 0 {
			s.markUIHello(uint32(req.Session))
			if req.Affinity != "" {
				s.engine.SetCaptureExclusion(req.Affinity)
				_ = s.engine.WriteStatusFile(s.dataDir)
			}
		}
		resp := s.engine.HandleIPC(req, s.verifier)
		out, _ := json.Marshal(resp)
		_, _ = w.Write(append(out, '\n'))
		_ = w.Flush()
		if resp.Reboot {
			s.triggerReboot("ipc-" + req.T)
		}
	}
}

func (s *lockService) markUIHello(session uint32) {
	// hello 里带 affinity 回报时同步进状态快照。
	s.mu.Lock()
	defer s.mu.Unlock()
	if p, ok := s.uiProcs[session]; ok {
		p.helloSeen = true
	}
}

// watchdog 每 2 秒：Locked 时保证每个活动会话都有 UI；
// UI 在完成 hello 后异常退出＝按「被杀」计入强拆计数（WORKORDER §2）。
// hello 前就退出的算启动失败：只审计＋退避，不计数（防崩溃回环把
// 机器拖进重启循环——这是对「UI 被杀计数」的工程解释，已写入细则）。
func (s *lockService) watchdog(ctx context.Context) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.watchdogTick()
		}
	}
}

func (s *lockService) watchdogTick() {
	state, _ := s.engine.State()
	s.mu.Lock()
	defer s.mu.Unlock()
	// 先回收已退出的 UI
	for sid, p := range s.uiProcs {
		if ev, _ := windows.WaitForSingleObject(p.handle, 0); ev == uint32(windows.WAIT_OBJECT_0) {
			_ = windows.CloseHandle(p.handle)
			delete(s.uiProcs, sid)
			if state == core.StateLocked && p.helloSeen {
				r := s.engine.TamperDetected("ui-killed")
				if r.Reboot {
					s.triggerReboot("ui-killed")
				}
			} else if state == core.StateLocked {
				s.audit.Write("ui-launch-failed", map[string]any{"session": sid})
				s.uiBackoff[sid] = time.Now().Add(30 * time.Second)
			}
		}
	}
	if state != core.StateLocked {
		return
	}
	for _, sid := range activeSessions() {
		if _, ok := s.uiProcs[sid]; ok {
			continue
		}
		if time.Now().Before(s.uiBackoff[sid]) {
			continue
		}
		if hp, pid, err := launchUIInSession(sid, filepath.Join(s.installDir, "QFLockUI.exe")); err == nil {
			s.uiProcs[sid] = &uiProc{handle: hp, pid: pid, startedAt: time.Now()}
		} else {
			s.audit.Write("ui-launch-failed", map[string]any{"session": sid, "err": err.Error()})
			s.uiBackoff[sid] = time.Now().Add(30 * time.Second)
		}
	}
}

var (
	wtsapi32                = windows.NewLazySystemDLL("wtsapi32.dll")
	procWTSEnumerateSession = wtsapi32.NewProc("WTSEnumerateSessionsW")
	procWTSFreeMemory       = wtsapi32.NewProc("WTSFreeMemory")
	procWTSQueryUserToken   = wtsapi32.NewProc("WTSQueryUserToken")
)

type wtsSessionInfo struct {
	SessionID      uint32
	_              uint32
	WinStationName uintptr
	State          uint32
	_              uint32
}

const wtsActive = 0

func activeSessions() []uint32 {
	var ptr uintptr
	var count uint32
	r, _, _ := procWTSEnumerateSession.Call(0, 0, 1,
		uintptr(unsafe.Pointer(&ptr)), uintptr(unsafe.Pointer(&count)))
	if r == 0 || ptr == 0 {
		return nil
	}
	defer procWTSFreeMemory.Call(ptr)
	size := unsafe.Sizeof(wtsSessionInfo{})
	var out []uint32
	for i := uint32(0); i < count; i++ {
		info := (*wtsSessionInfo)(unsafe.Pointer(ptr + uintptr(i)*size))
		if info.State == wtsActive && info.SessionID != 0 {
			out = append(out, info.SessionID)
		}
	}
	return out
}

// launchUIInSession 以会话用户身份启动 UI（仿 MeshAgent 派生会话进程的做法）。
func launchUIInSession(sessionID uint32, exePath string) (windows.Handle, uint32, error) {
	var token windows.Token
	r, _, callErr := procWTSQueryUserToken.Call(uintptr(sessionID), uintptr(unsafe.Pointer(&token)))
	if r == 0 {
		return 0, 0, callErr
	}
	defer token.Close()
	si := &windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfo{}))}
	si.Desktop, _ = windows.UTF16PtrFromString("winsta0\\default")
	pi := &windows.ProcessInformation{}
	cmdline, _ := windows.UTF16PtrFromString("\"" + exePath + "\"")
	if err := windows.CreateProcessAsUser(token, nil, cmdline, nil, nil, false, 0, nil, nil, si, pi); err != nil {
		return 0, 0, err
	}
	_ = windows.CloseHandle(pi.Thread)
	return pi.Process, pi.ProcessId, nil
}

// triggerReboot 执行「满 5 次」重启：状态与 marker 已由状态机先行落盘。
func (s *lockService) triggerReboot(source string) {
	s.mu.Lock()
	if s.rebooting {
		s.mu.Unlock()
		return
	}
	s.rebooting = true
	s.mu.Unlock()
	s.audit.Write("reboot-triggered", map[string]any{"source": source})
	go func() {
		time.Sleep(1 * time.Second)
		if err := initiateReboot(); err != nil {
			logLine("reboot failed: %v", err)
		}
	}()
}

var (
	advapi32                    = windows.NewLazySystemDLL("advapi32.dll")
	procInitSystemShutdownEx    = advapi32.NewProc("InitiateSystemShutdownExW")
)

func initiateReboot() error {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(),
		windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	var priv windows.LUID
	if err := windows.LookupPrivilegeValue(nil, windows.StringToUTF16Ptr("SeShutdownPrivilege"), &priv); err != nil {
		return err
	}
	tp := windows.Tokenprivileges{
		PrivilegeCount: 1,
		Privileges: [1]windows.LUIDAndAttributes{
			{Luid: priv, Attributes: windows.SE_PRIVILEGE_ENABLED},
		},
	}
	if err := windows.AdjustTokenPrivileges(token, false, &tp, 0, nil, nil); err != nil {
		return err
	}
	msg, _ := windows.UTF16PtrFromString("QFRemote 本机锁：本地解锁连续失败次数已达上限，系统将重启。")
	r, _, callErr := procInitSystemShutdownEx.Call(
		0, uintptr(unsafe.Pointer(msg)), 5, 1, 1, 0x80000000,
	)
	if r == 0 {
		return fmt.Errorf("InitiateSystemShutdownExW: %v", callErr)
	}
	return nil
}

// Execute 是 svc.Handler 的入口。
func (s *lockService) Execute(args []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	const cmdsAccepted = svc.AcceptStop | svc.AcceptShutdown
	changes <- svc.Status{State: svc.StartPending}
	if err := s.setup(); err != nil {
		logLine("setup failed: %v", err)
		return false, 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.servePipe(ctx)
	go s.watchdog(ctx)
	go func() { // inbox 定时处理（runcommands 的 apply 是加速触发，这条是兜底）
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.processInbox()
			}
		}
	}()
	go func() { // status.json 心跳（控制端据 UpdatedAt 判组件存活）
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				_ = s.engine.WriteStatusFile(s.dataDir)
			}
		}
	}()
	changes <- svc.Status{State: svc.Running, Accepts: cmdsAccepted}
	for {
		c := <-r
		switch c.Cmd {
		case svc.Interrogate:
			changes <- c.CurrentStatus
		case svc.Stop, svc.Shutdown:
			s.audit.Write("service-stop", nil)
			changes <- svc.Status{State: svc.StopPending}
			return false, 0
		}
	}
}

func main() {
	if err := svc.Run(serviceName, &lockService{}); err != nil {
		logLine("svc.Run failed: %v", err)
		os.Exit(1)
	}
}

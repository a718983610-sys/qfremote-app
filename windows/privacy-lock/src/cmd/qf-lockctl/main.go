// qf-lockctl 是 QFRemote 本机锁的命令桥。
//
// 生产模式（Windows，连服务命名管道）：只支持 apply / status——
// 这是 runcommands 唯一需要的两个动作，命令本身不带任何秘密。
// 实验室模式（--standalone，给定 --data 目录）：进程内直接驱动
// core 状态机，开放 arm/disarm/unlock/recover 供端到端自测；
// 它绕过服务进程，只许在实验环境使用（生产数据目录的 ACL 本来
// 就只放行 SYSTEM/管理员，能碰目录者已在本机威胁模型之外）。
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/term"

	"qfremote/qflock/internal/core"
	"qfremote/qflock/internal/httpsverify"
	"qfremote/qflock/internal/updater"
)

var (
	flagData       = flag.String("data", "", "数据目录（standalone 必需；Windows 生产默认 %ProgramData%\\QFRemote\\Lock）")
	flagConfig     = flag.String("config", "", "device.json 路径（缺省在数据目录与程序目录找）")
	flagStandalone = flag.Bool("standalone", false, "实验室模式：进程内直接驱动状态机")
	flagPassword   = flag.String("password", "", "仅 standalone 且 QFLOCK_LAB=1 时可用：免交互给密码（自动化测试专用）")
)

func fatal(code string) {
	fmt.Fprintln(os.Stderr, code)
	os.Exit(1)
}

func readDeviceConfig() (*core.DeviceConfig, string, error) {
	candidates := []string{}
	if *flagConfig != "" {
		candidates = append(candidates, *flagConfig)
	}
	if *flagData != "" {
		candidates = append(candidates, filepath.Join(*flagData, "device.json"))
	}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "device.json"))
	}
	for _, p := range candidates {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var cfg core.DeviceConfig
		if json.Unmarshal(raw, &cfg) == nil {
			return &cfg, p, nil
		}
	}
	return nil, "", fmt.Errorf("device.json not found in %v", candidates)
}

// standaloneEnv 是实验室模式的一次性引擎装配（每条命令一个进程，
// 正好模拟真实的跨进程/跨重启持久化）。
type standaloneEnv struct {
	engine *core.Engine
	dir    string
	cfg    *core.DeviceConfig
	prot   core.Protector
}

func openStandalone() *standaloneEnv {
	if *flagData == "" {
		fatal("E_USAGE: --data required in standalone mode")
	}
	cfg, _, err := readDeviceConfig()
	if err != nil {
		// 实验环境允许无 device.json：用占位配置（机主名可由 recover 时比对）。
		cfg = &core.DeviceConfig{OwnerUsername: os.Getenv("QFLOCK_OWNER"), ComponentVersion: "2.0.3-lab"}
		if h := os.Getenv("QFLOCK_SERVER_HOST"); h != "" {
			cfg.ServerHost = h
		}
	}
	prot, err := newStandaloneProtector(*flagData)
	if err != nil {
		fatal("E_PROTECT: " + err.Error())
	}
	if err := os.MkdirAll(filepath.Join(*flagData, "inbox"), 0o755); err != nil {
		fatal("E_IO: " + err.Error())
	}
	audit := core.NewAuditLog(filepath.Join(*flagData, "audit.log"))
	eng, err := core.NewEngine(core.NewStore(*flagData, prot), audit, *cfg)
	if err != nil {
		fatal("E_ENGINE: " + err.Error())
	}
	env := &standaloneEnv{engine: eng, dir: *flagData, cfg: cfg, prot: prot}
	eng.OnChange = func() { _ = eng.WriteStatusFile(*flagData) }
	// 实验室同样装配自更新执行体（安装目录按 exe 所在目录，与生产一致）。
	if exe, err := os.Executable(); err == nil {
		eng.Updater = updater.New(updater.Config{
			InstallDir: filepath.Dir(exe), DataDir: *flagData,
			ServerHost: cfg.ServerHost, ServerPort: cfg.ServerPort,
			Audit: func(ev string, fields map[string]any) { audit.Write(ev, fields) },
		})
	}
	// 与服务一致：设备密钥常驻，公钥随每次 status 写入（调度方据此加密信封）。
	if dk, err := core.LoadOrCreateDeviceKey(*flagData, prot); err == nil {
		if pemStr, err := dk.PublicKeyPEM(); err == nil {
			eng.SetDevicePublicKeyPEM(pemStr)
		}
	}
	_ = eng.WriteStatusFile(*flagData)
	return env
}

func (env *standaloneEnv) verifier() core.LoginVerifier {
	if env.cfg.ServerHost == "" {
		return stubVerifier{}
	}
	return &httpsverify.Verifier{Host: env.cfg.ServerHost, Port: env.cfg.ServerPort, NodeID: env.cfg.NodeID}
}

// stubVerifier 仅在未配置服务器时占位（实验室逻辑测试用替身队列，
// 见 core 测试；ctl standalone 主要验状态机与信封，不验网络）。
type stubVerifier struct{}

func (stubVerifier) VerifyLogin(username, password string) (core.VerifyKind, string) {
	return core.VerifyUnreachable, ""
}

func promptPassword(label string) string {
	if *flagPassword != "" && os.Getenv("QFLOCK_LAB") == "1" && *flagStandalone {
		return *flagPassword
	}
	fmt.Fprint(os.Stderr, label)
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		fatal("E_IO: cannot read password")
	}
	return string(b)
}

func printResult(r core.Result) {
	out, _ := json.Marshal(r)
	fmt.Println(string(out))
	if !r.OK {
		os.Exit(2)
	}
}

func printIPC(r core.IPCResponse) {
	out, _ := json.Marshal(r)
	fmt.Println(string(out))
	if !r.OK {
		os.Exit(2)
	}
}

func loadDispatcherPubKey(cfgDir string) ed25519.PublicKey {
	for _, p := range []string{
		filepath.Join(cfgDir, "dispatcher-pubkey.txt"),
		filepath.Join(*flagData, "dispatcher-pubkey.txt"),
	} {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
		if err == nil && len(key) == ed25519.PublicKeySize {
			return ed25519.PublicKey(key)
		}
	}
	return nil
}

// processInboxStandalone 与服务内的 inbox 处理共用同一逻辑顺序：
// 逐个文件解析 → ProcessEnvelope → 无论成败删除（防重放死循环，
// 拒绝原因已进审计）。
func processInboxStandalone(env *standaloneEnv) {
	inbox := filepath.Join(env.dir, "inbox")
	entries, _ := os.ReadDir(inbox)
	devKey, err := core.LoadOrCreateDeviceKey(env.dir, env.prot)
	if err != nil {
		fatal("E_KEY: " + err.Error())
	}
	if pemStr, err := devKey.PublicKeyPEM(); err == nil {
		env.engine.SetDevicePublicKeyPEM(pemStr)
	}
	pub := loadDispatcherPubKey(env.dir)
	if pub == nil {
		fmt.Fprintln(os.Stderr, "warning: dispatcher-pubkey.txt not found; envelopes will be rejected")
	}
	processed := 0
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		p := filepath.Join(inbox, ent.Name())
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var envlope core.Envelope
		if err := json.Unmarshal(raw, &envlope); err != nil {
			_ = os.Remove(p)
			continue
		}
		r := env.engine.ProcessEnvelope(&envlope, devKey.Priv, pub)
		out, _ := json.Marshal(r)
		fmt.Printf("%s -> %s\n", ent.Name(), string(out))
		_ = os.Remove(p)
		processed++
	}
	if processed == 0 {
		fmt.Println("inbox empty")
	}
	_ = env.engine.WriteStatusFile(env.dir)
}

func main() {
	flag.Parse()
	args := flag.Args()
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "usage: qf-lockctl [--standalone --data DIR] <status|apply|arm|disarm|unlock|recover>")
		os.Exit(1)
	}
	cmd := args[0]

	if !*flagStandalone {
		runPipeMode(cmd)
		return
	}

	env := openStandalone()
	switch cmd {
	case "status":
		_ = env.engine.WriteStatusFile(env.dir)
		raw, err := os.ReadFile(filepath.Join(env.dir, "status.json"))
		if err != nil {
			fatal("E_IO: " + err.Error())
		}
		fmt.Println(string(raw))
	case "apply":
		processInboxStandalone(env)
	case "arm":
		pw := promptPassword("设置本次锁屏密码：")
		if pw == "" {
			fatal("E_BAD_PASSWORD: empty password not allowed")
		}
		printResult(env.engine.Arm(pw, "local", "local"))
	case "disarm":
		printResult(env.engine.Disarm("local-admin"))
	case "unlock":
		pw := promptPassword("输入本次锁屏密码：")
		printIPC(env.engine.HandleIPC(core.IPCRequest{T: "unlock", Password: pw}, env.verifier()))
	case "recover":
		user := os.Getenv("QFLOCK_USER")
		lpw := promptPassword("QFRemote 登录密码：")
		npw := promptPassword("设置新的锁屏密码：")
		printIPC(env.engine.HandleIPC(core.IPCRequest{T: "recover", Username: user, LoginPassword: lpw, NewPassword: npw}, env.verifier()))
	default:
		fatal("E_USAGE: unknown command " + cmd)
	}
}

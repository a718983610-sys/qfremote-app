//go:build windows

// qf-lockupdater 是隐私锁组件的独立更新执行体（2.0.3 起）。
//
// 它由运行中的 QFLockSvc 以分离进程拉起，任务是跑完包内的
// install-upgrade.ps1（备份→停服务→换文件→改版号→启服务→验版本，
// 失败自动回滚），然后把结果写进数据目录的 update-result.json。
// 它必须独立于服务存活：服务被停掉替换时它就是唯一还醒着的进程。
// 本程序不做任何业务判断，替换规则全在 install-upgrade.ps1 里。
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

type jobFile struct {
	Version    string `json:"version"`
	PkgDir     string `json:"pkgDir"`
	InstallDir string `json:"installDir"`
	DataDir    string `json:"dataDir"`
	LaunchedAt string `json:"launchedAt"`
}

type resultFile struct {
	Version      string `json:"version"`      // 目标版本
	OK           bool   `json:"ok"`           // 升级脚本是否成功
	FinalVersion string `json:"finalVersion"` // 结束后 status.json 实际回报的版本
	RolledBack   bool   `json:"rolledBack"`   // FinalVersion 与目标不符且服务已恢复旧版时为 true（尽力判断）
	At           string `json:"at"`
	Detail       string `json:"detail,omitempty"`
}

func main() {
	jobPath := flag.String("job", "", "任务单 job.json 路径")
	flag.Parse()
	if *jobPath == "" {
		fmt.Fprintln(os.Stderr, "usage: qf-lockupdater --job <job.json>")
		os.Exit(2)
	}
	raw, err := os.ReadFile(*jobPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "read job:", err)
		os.Exit(2)
	}
	var job jobFile
	if err := json.Unmarshal(raw, &job); err != nil {
		fmt.Fprintln(os.Stderr, "parse job:", err)
		os.Exit(2)
	}
	os.Exit(run(&job))
}

func logLine(job *jobFile, format string, a ...any) {
	line := time.Now().UTC().Format(time.RFC3339) + " [updater] " + fmt.Sprintf(format, a...) + "\n"
	f, err := os.OpenFile(filepath.Join(job.DataDir, "update.log"),
		os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		defer f.Close()
		_, _ = f.WriteString(line)
	}
}

func readStatusVersion(dataDir string) string {
	raw, err := os.ReadFile(filepath.Join(dataDir, "status.json"))
	if err != nil {
		return ""
	}
	var st struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &st) != nil {
		return ""
	}
	return st.Version
}

func run(job *jobFile) int {
	logLine(job, "start target=%s pkg=%s", job.Version, job.PkgDir)
	script := filepath.Join(job.PkgDir, "install-upgrade.ps1")
	res := resultFile{Version: job.Version, At: time.Now().UTC().Format(time.RFC3339)}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell", "-NoProfile", "-NonInteractive",
		"-ExecutionPolicy", "Bypass", "-File", script,
		"-InstallDir", job.InstallDir, "-DataDir", job.DataDir, "-ExpectVersion", job.Version)
	out, err := cmd.CombinedOutput()
	logLine(job, "script output:\n%s", string(out))
	if err != nil {
		res.Detail = "install-upgrade.ps1 failed: " + err.Error()
		logLine(job, "script failed: %v", err)
	} else {
		res.OK = true
	}
	// 脚本内部已做过版本核对与回滚；这里再读一次 status.json 留档，
	// 给调度侧与站长一个明确的成败落点。
	res.FinalVersion = readStatusVersion(job.DataDir)
	if res.OK && res.FinalVersion != job.Version {
		res.OK = false
		res.Detail = "status.json version after upgrade = " + res.FinalVersion
	}
	if !res.OK && res.FinalVersion != "" && res.FinalVersion != job.Version {
		res.RolledBack = true
	}
	raw, _ := json.MarshalIndent(res, "", "  ")
	if werr := os.WriteFile(filepath.Join(job.DataDir, "update-result.json"), raw, 0o600); werr != nil {
		logLine(job, "write result failed: %v", werr)
	}
	logLine(job, "done ok=%v final=%s", res.OK, res.FinalVersion)
	if res.OK {
		return 0
	}
	return 1
}

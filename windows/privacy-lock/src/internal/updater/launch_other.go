//go:build !windows

package updater

import (
	"os/exec"
	"syscall"
)

// launchDetached 非 Windows 平台实现（实验室/测试用）：Setsid 脱离
// 当前会话，语义与 Windows 版的分离进程一致。
func launchDetached(exePath, jobPath string) error {
	cmd := exec.Command(exePath, "--job", jobPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd.Start()
}

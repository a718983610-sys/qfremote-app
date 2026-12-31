//go:build windows

package updater

import (
	"os/exec"
	"syscall"
)

// launchDetached 以「分离进程」拉起更新进程：不继承服务进程的
// 作业对象/控制台，服务被停掉时它不受影响、继续完成替换与重启服务。
func launchDetached(exePath, jobPath string) error {
	cmd := exec.Command(exePath, "--job", jobPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: 0x00000008 /* DETACHED_PROCESS */ | 0x00000200, /* CREATE_NEW_PROCESS_GROUP */
	}
	return cmd.Start()
}

//go:build !windows

package main

import (
	"fmt"
	"os"

	"qfremote/qflock/internal/core"
)

// 非 Windows 没有命名管道服务：生产模式直接报 E_PIPE_DOWN，
// 实验室请用 --standalone。
func runPipeMode(cmd string) {
	fmt.Fprintf(os.Stderr, "%s: lock service pipe exists only on Windows; use --standalone for lab\n", core.CodePipeDown)
	os.Exit(1)
}

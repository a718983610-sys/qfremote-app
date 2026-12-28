//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"qfremote/qflock/internal/core"
	"qfremote/qflock/internal/pipewin"
)

const pipePath = `\\.\pipe\QFLockSvc`

// runPipeMode 是生产模式：只做 apply / status 两个无秘密动作。
// arm/disarm/unlock/recover 在生产 ctl 里一律拒绝——本地操作面是
// 锁屏 UI，远程操作面是签名信封，不给 ctl 开第三条路（WORKORDER §8）。
func runPipeMode(cmd string) {
	switch cmd {
	case "apply", "status":
		// 继续往下走管道
	default:
		fmt.Fprintf(os.Stderr, "E_USAGE: production ctl only supports apply/status (got %q)\n", cmd)
		os.Exit(1)
	}
	conn, err := pipewin.DialTimeout(pipePath, 3*time.Second)
	if err != nil {
		fatal(core.CodePipeDown + ": lock service not reachable")
	}
	defer conn.Close()
	req, _ := json.Marshal(core.IPCRequest{T: cmd})
	if _, err := conn.Write(append(req, '\n')); err != nil {
		fatal(core.CodePipeDown + ": write failed")
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		fatal(core.CodePipeDown + ": no response")
	}
	fmt.Print(string(line))
	if cmd == "status" {
		// status.json 是控制端读的同一份快照，能读到就一并打印全量。
		if data := defaultDataDir(); data != "" {
			if raw, err := os.ReadFile(filepath.Join(data, "status.json")); err == nil {
				fmt.Println(string(raw))
			}
		}
	}
}

func defaultDataDir() string {
	if *flagData != "" {
		return *flagData
	}
	if pd := os.Getenv("ProgramData"); pd != "" {
		return filepath.Join(pd, "QFRemote", "Lock")
	}
	return ""
}

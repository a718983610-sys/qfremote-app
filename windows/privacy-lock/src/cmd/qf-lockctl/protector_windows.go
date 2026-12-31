//go:build windows

package main

import "qfremote/qflock/internal/core"

// Windows 上 standalone 实验模式与服务共用 DPAPI 机器级保护。
func newStandaloneProtector(dir string) (core.Protector, error) {
	return core.NewMachineProtector()
}

//go:build !windows

package main

import "qfremote/qflock/internal/core"

// 非 Windows 实验室用 AES 文件密钥替身（仅自测，见 core/protect_other.go）。
func newStandaloneProtector(dir string) (core.Protector, error) {
	return core.NewLabProtector(dir)
}

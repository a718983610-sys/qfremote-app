// Package core 是 QFRemote 本机锁的平台中立核心：状态机、密码哈希、
// 持久化、命令信封、审计、状态快照。Windows 服务与 UI 只做宿主，
// 全部规则在这里实现并在任意平台可测。
//
// 定版规格：~/workspace/qfremote/privacy-lock-plan.md
// 工单细则：~/workspace/qfremote/privacy-lock-impl/WORKORDER.md
package core

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2id 参数（WORKORDER §3）。64MiB/t3 在普通笔记本约 0.3~0.7 秒，
// 本地解锁可接受，同时让离线爆破成本足够高。
const (
	argonMemoryKiB = 64 * 1024
	argonTime      = 3
	argonThreads   = 2
	argonKeyLen    = 32
	argonSaltLen   = 16
)

// HashPassword 把一次性密码编码为 PHC 串：$argon2id$v=19$m=..,t=..,p=..$salt$hash
func HashPassword(pw string) (string, error) {
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	h := argon2.IDKey([]byte(pw), salt, argonTime, argonMemoryKiB, argonThreads, argonKeyLen)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		argonMemoryKiB, argonTime, argonThreads,
		enc.EncodeToString(salt), enc.EncodeToString(h)), nil
}

// VerifyPassword 常量时间校验。PHC 串不合法一律返回 false。
func VerifyPassword(pw, phc string) bool {
	parts := strings.Split(phc, "$")
	// ["", "argon2id", "v=19", "m=..,t=..,p=..", salt, hash]
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var memKiB, t uint32
	var p uint8
	for _, kv := range strings.Split(parts[3], ",") {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			return false
		}
		n, err := strconv.ParseUint(v, 10, 32)
		if err != nil {
			return false
		}
		switch k {
		case "m":
			memKiB = uint32(n)
		case "t":
			t = uint32(n)
		case "p":
			p = uint8(n)
		}
	}
	enc := base64.RawStdEncoding
	salt, err := enc.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := enc.DecodeString(parts[5])
	if err != nil || len(want) == 0 {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, t, memKiB, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// ZeroString 尽力清零字符串背后的字节（Go 字符串不可变，这只能清掉
// 我们自己持有的 []byte 副本；调用方应优先用 []byte 传递密码）。
func ZeroBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

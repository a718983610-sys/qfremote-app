//go:build !windows

package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

// aesFileProtector 仅供 Linux 实验室自测：密钥放在数据目录同级的
// lab-key.bin。它模拟 DPAPI 的接口形状（机器绑定、接口一致），
// 让状态机/持久化/信封全链能在 Linux 上跑通；生产 Windows 构建
// 走 protect_windows.go 的 DPAPI，两条路径互斥编译，不会带错。
type aesFileProtector struct{ key []byte }

func NewLabProtector(dir string) (Protector, error) {
	kf := filepath.Join(dir, "lab-key.bin")
	key, err := os.ReadFile(kf)
	if err != nil {
		key = make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		if err := os.WriteFile(kf, key, 0o600); err != nil {
			return nil, err
		}
	}
	if len(key) != 32 {
		return nil, errors.New("lab key length invalid")
	}
	return &aesFileProtector{key: key}, nil
}

// NewMachineProtector 在非 Windows 上不存在生产实现，明确报错，
// 防止有人把实验构建误当生产包。
func NewMachineProtector() (Protector, error) {
	return nil, errors.New("machine protector is Windows-only (DPAPI); use NewLabProtector for lab builds")
}

func (p *aesFileProtector) Protect(plain []byte) ([]byte, error) {
	g, err := newGCM(p.key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return g.Seal(nonce, nonce, plain, nil), nil
}

func (p *aesFileProtector) Unprotect(cipherText []byte) ([]byte, error) {
	g, err := newGCM(p.key)
	if err != nil {
		return nil, err
	}
	ns := g.NonceSize()
	if len(cipherText) < ns {
		return nil, errors.New("ciphertext too short")
	}
	return g.Open(nil, cipherText[:ns], cipherText[ns:], nil)
}

func newGCM(key []byte) (cipher.AEAD, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(b)
}

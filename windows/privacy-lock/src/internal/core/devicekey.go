package core

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
)

// DeviceKey 是设备 RSA-3072 密钥对：控制侧把新密码加密到公钥，
// 私钥只存本机（经 Protector 保护落盘），服务器全程只见密文。
type DeviceKey struct {
	Priv *rsa.PrivateKey
}

func deviceKeyPath(dir string) string { return filepath.Join(dir, "device-key.dat") }

// LoadOrCreateDeviceKey 加载或首次生成设备密钥。
func LoadOrCreateDeviceKey(dir string, prot Protector) (*DeviceKey, error) {
	path := deviceKeyPath(dir)
	if raw, err := os.ReadFile(path); err == nil {
		cipher, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
		if err != nil {
			return nil, err
		}
		der, err := prot.Unprotect(cipher)
		if err != nil {
			return nil, err
		}
		k, err := x509.ParsePKCS8PrivateKey(der)
		if err != nil {
			return nil, err
		}
		rk, ok := k.(*rsa.PrivateKey)
		if !ok {
			return nil, errUnsupportedKey
		}
		return &DeviceKey{Priv: rk}, nil
	}
	priv, err := rsa.GenerateKey(rand.Reader, 3072)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	cipher, err := prot.Protect(der)
	if err != nil {
		return nil, err
	}
	encoded := base64.StdEncoding.EncodeToString(cipher)
	if err := os.WriteFile(path, []byte(encoded), 0o600); err != nil {
		return nil, err
	}
	return &DeviceKey{Priv: priv}, nil
}

var errUnsupportedKey = &keyError{"device key is not RSA"}

type keyError struct{ s string }

func (e *keyError) Error() string { return e.s }

// PublicKeyPEM 导出 PEM 供 status.json 与调度工具读取。
func (k *DeviceKey) PublicKeyPEM() (string, error) {
	der, err := x509.MarshalPKIXPublicKey(&k.Priv.PublicKey)
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})), nil
}

// ParsePublicKeyPEM 供调度工具与测试解析设备公钥。
func ParsePublicKeyPEM(s string) (*rsa.PublicKey, error) {
	block, _ := pem.Decode([]byte(s))
	if block == nil {
		return nil, &keyError{"no PEM block"}
	}
	k, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	rk, ok := k.(*rsa.PublicKey)
	if !ok {
		return nil, errUnsupportedKey
	}
	return rk, nil
}

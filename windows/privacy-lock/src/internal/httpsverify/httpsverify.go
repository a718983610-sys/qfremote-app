// Package httpsverify 实现找回链一的服务器验密（3.0 QFCore 候选）。
//
// 旧实现经旧传输控制通道验密；3.0 改走站内 HTTPS 核验面
// POST /license/api/verify-password（只回 ok 与否，不回账号资料，
// 服务端失败锁定与审计口径见 server/ext）。旧配置端口 8443 是旧
// 控制通道端口，HTTPS 核验一律走 443（配置为其他端口时尊重配置）。
// TLS 用系统根证书正常校验，不跳过校验；服务器须用公开证书域名
// （如 app.qfremote.top），自签 IP 地址将判不可达、不计数。
// 已知差距：核验面不回账号可见设备清单，旧实现附带的「账号能看到
// 本机节点」核对在此版取消，机主一致性仍由 core 按登记机主核对。
package httpsverify

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"qfremote/qflock/internal/core"
)

// Verifier 是 core.LoginVerifier 的生产实现。
type Verifier struct {
	Host    string
	Port    int // 0 或 8443（旧控制通道端口）时用 443
	NodeID  string // 保留字段兼容配置；HTTPS 核验面不核对节点
	Timeout time.Duration
	// Client 供测试注入；nil 时用默认客户端。
	Client *http.Client
	// BaseURL 供测试注入完整基址；空时按 Host/Port 拼 https 基址。
	BaseURL string
}

type verifyResp struct {
	OK   bool   `json:"ok"`
	Code string `json:"code"`
}

func (v *Verifier) baseURL() string {
	if v.BaseURL != "" {
		return strings.TrimRight(v.BaseURL, "/")
	}
	port := v.Port
	if port == 0 || port == 8443 {
		port = 443
	}
	return "https://" + net.JoinHostPort(v.Host, fmt.Sprint(port))
}

func (v *Verifier) VerifyLogin(username, password string) (core.VerifyKind, string) {
	timeout := v.Timeout
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	body, err := json.Marshal(map[string]string{"username": username, "password": password})
	if err != nil {
		return core.VerifyUnreachable, ""
	}
	req, err := http.NewRequest(http.MethodPost, v.baseURL()+"/license/api/verify-password", bytes.NewReader(body))
	if err != nil {
		return core.VerifyUnreachable, ""
	}
	req.Header.Set("Content-Type", "application/json")
	client := v.Client
	if client == nil {
		client = &http.Client{Timeout: timeout}
	}
	resp, err := client.Do(req)
	if err != nil {
		return core.VerifyUnreachable, ""
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil || resp.StatusCode != http.StatusOK {
		return core.VerifyUnreachable, ""
	}
	var vr verifyResp
	if err := json.Unmarshal(raw, &vr); err != nil {
		return core.VerifyUnreachable, ""
	}
	if vr.OK {
		return core.VerifyOK, strings.ToLower(strings.TrimSpace(username))
	}
	switch vr.Code {
	case "VERIFY_FAILED", "VERIFY_LOCKED":
		return core.VerifyBadCredentials, ""
	default:
		return core.VerifyUnreachable, ""
	}
}

package core

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// UpdateInfo 是 op=update 信封携带的组件包坐标（2.0.3 起）。
// 三个字段全部进 Ed25519 签名域（见 envelope.go 的 signingPayload），
// 篡改任一字段都会让验签失败。组件下载后还要再验一次 SHA256 与
// 本结构体的 Sha256 逐字比对（大小写不敏感），双保险缺一不可。
type UpdateInfo struct {
	Version string `json:"version"` // 目标组件版本，如 "2.0.3"
	URL     string `json:"url"`     // 组件包下载地址（只允自家来源，见 AllowedUpdateURL）
	SHA256  string `json:"sha256"`  // 组件包 SHA256（64 位十六进制）
}

// UpdateExecutor 是宿主注入的自更新执行体：下载→验指纹→解包→
// 拉起独立更新进程完成自替换。core 不做网络与文件替换，只在
// 信封校验全过后调用它一次；返回 nil 表示更新进程已成功拉起
// （真正的替换与重启发生在那个独立进程里，结果以新版服务写出的
// status.json 的 version 字段对账）。
type UpdateExecutor interface {
	ExecuteUpdate(info UpdateInfo) error
}

// selfUpdateOrigin 是组件包的自家直连来源（东京服务器 MeshCentral）。
const selfUpdateOriginHost = "54.248.9.192"
const selfUpdateOriginPort = 8443

// AllowedUpdateURL 是下载地址白名单（信封层强制）：
//   - 只允 https、无 userinfo；
//   - 自家直连来源 54.248.9.192:8443（任意路径，含 /dl/ 与根路径）；
//   - 或本机登记的服务器地址（device.json 的 serverHost:serverPort）
//     且路径在 /dl/ 之下（经本站下载点转发的形态）。
//
// 其余一律拒绝。注意 cfg 的 serverHost 在现网就是 54.248.9.192，
// 两条规则主要差在「/dl/ 前缀」要求上：直连来源不设前缀限制，
// 是因为 MeshCentral 的 public 目录同时以根路径直出组件包。
func AllowedUpdateURL(raw string, cfgHost string, cfgPort int) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" {
		return false
	}
	host := u.Hostname()
	port := u.Port()
	if port == "" {
		port = "443"
	}
	if host == selfUpdateOriginHost && port == strconv.Itoa(selfUpdateOriginPort) {
		return true
	}
	if cfgHost != "" && cfgPort > 0 && host == cfgHost && port == strconv.Itoa(cfgPort) &&
		strings.HasPrefix(u.Path, "/dl/") {
		return true
	}
	return false
}

// ValidSHA256Hex 校验指纹字段格式（64 位十六进制）。
func ValidSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F') {
			return false
		}
	}
	return true
}

// CompareVersions 比较点分十进制版本号（"2.0.10" > "2.0.9"）。
// 只接受纯数字段；格式不对返回 error。返回 -1/0/1（a 对 b）。
func CompareVersions(a, b string) (int, error) {
	pa, err := parseVersion(a)
	if err != nil {
		return 0, err
	}
	pb, err := parseVersion(b)
	if err != nil {
		return 0, err
	}
	n := len(pa)
	if len(pb) > n {
		n = len(pb)
	}
	for i := 0; i < n; i++ {
		var x, y int
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		if x != y {
			if x < y {
				return -1, nil
			}
			return 1, nil
		}
	}
	return 0, nil
}

func parseVersion(s string) ([]int, error) {
	if s == "" {
		return nil, errors.New("empty version")
	}
	parts := strings.Split(s, ".")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			return nil, fmt.Errorf("bad version %q", s)
		}
		for _, c := range p {
			if c < '0' || c > '9' {
				return nil, fmt.Errorf("bad version %q", s)
			}
		}
		n, err := strconv.Atoi(p)
		if err != nil {
			return nil, fmt.Errorf("bad version %q", s)
		}
		out = append(out, n)
	}
	return out, nil
}

// processUpdate 是 op=update 的信封层处理：本地校验全过才把活
// 交给执行体。所有拒绝都在审计里留痕（update-rejected＋reason），
// 且与坏信封一样不计入失败计数（远程不存在解锁尝试）。
func (e *Engine) processUpdate(env *Envelope) Result {
	reject := func(reason string, fields map[string]any) Result {
		f := map[string]any{"reason": reason, "id": env.ID, "by": env.By}
		for k, v := range fields {
			f[k] = v
		}
		e.audit.Write("update-rejected", f)
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeUpdateRejected, false)
	}
	info := env.Update
	if info == nil {
		return reject("missing-update", nil)
	}
	cur := e.cfg.ComponentVersion
	cmp, err := CompareVersions(info.Version, cur)
	if err != nil {
		return reject("bad-version", map[string]any{"version": info.Version})
	}
	if cmp <= 0 {
		// 只许严格更高版本：同版本与低版本一律拒绝（防降级）。
		return reject("not-newer", map[string]any{"version": info.Version, "current": cur})
	}
	if !ValidSHA256Hex(info.SHA256) {
		return reject("bad-sha256", map[string]any{"version": info.Version})
	}
	if !AllowedUpdateURL(info.URL, e.cfg.ServerHost, e.cfg.ServerPort) {
		return reject("url-not-allowed", map[string]any{"version": info.Version})
	}
	if e.Updater == nil {
		return reject("no-updater", map[string]any{"version": info.Version})
	}
	if err := e.Updater.ExecuteUpdate(*info); err != nil {
		e.audit.Write("update-launch-failed", map[string]any{"id": env.ID, "version": info.Version, "err": err.Error()})
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeUpdateFailed, false)
	}
	e.audit.Write("update-accepted", map[string]any{"id": env.ID, "by": env.By, "version": info.Version, "from": cur})
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.result(CodeOK, true)
}

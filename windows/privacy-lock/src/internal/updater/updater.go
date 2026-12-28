// Package updater 是隐私锁组件的签名自更新执行体（2.0.3 起）。
//
// 机制（为什么要多一个独立进程）：QFLockService.exe 运行中无法替换
// 自身文件（Windows 文件锁），所以服务本体只做「下载＋验指纹＋解包＋
// 拉起更新进程」四步，真正的停服务→替换→启服务由独立进程
// qf-lockupdater.exe 在服务之外完成：
//
//	服务（LocalSystem，常驻）
//	  └─ updater.ExecuteUpdate（信封校验已由 core 完成）
//	       1. 从信封给的自家地址下载组件包到 数据目录\update-work\
//	       2. 流式算 SHA256 与信封里的指纹比对，不符立刻删包中止
//	       3. 解包到 update-work\pkg\（防 zip 路径穿越、限总大小）
//	       4. 校验包结构（app 四件＋install-upgrade.ps1）
//	       5. 写 update-work\job.json，以「分离进程」方式拉起包内的
//	          qf-lockupdater.exe 后立即返回（服务随后会被它停掉）
//	qf-lockupdater.exe（独立进程，脱离服务存活）
//	  └─ 跑 install-upgrade.ps1：先把现有程序与 device.json 备份到
//	     安装目录\backup\ → 停服务 → 换文件 → 改 device.json 的
//	     componentVersion → 启服务 → 轮询 status.json 确认新版本号
//	     且心跳新鲜；失败则自动回滚 backup 并重启旧版服务。
//	     结果写 数据目录\update-result.json（服务下次启动时读走进审计）。
//
// 对账凭据只有一个：新版服务写出的 status.json 的 version 字段
// （源头是 device.json 的 componentVersion）。调度侧轮询它判成败。
package updater

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"qfremote/qflock/internal/core"
)

// Config 是宿主（服务/ctl）注入的执行参数。
type Config struct {
	InstallDir string // C:\Program Files\QFRemote\Lock
	DataDir    string // C:\ProgramData\QFRemote\Lock
	ServerHost string // device.json 的 serverHost（URL 白名单复检用）
	ServerPort int

	// HTTPClient 可注入（测试用）；nil 时用带总超时的默认客户端。
	HTTPClient *http.Client
	// HelperPath 覆盖更新进程路径（测试用）；空则用解包出的
	// pkg\app\qf-lockupdater.exe。
	HelperPath string
	// Audit 可选：宿主审计写入端（事件名 update-*）。nil 则不记。
	Audit func(ev string, fields map[string]any)
	// Now 可注入（测试用）。
	Now func() time.Time
}

type Updater struct {
	cfg Config
	mu  sync.Mutex
}

func New(cfg Config) *Updater { return &Updater{cfg: cfg} }

func (u *Updater) now() time.Time {
	if u.cfg.Now != nil {
		return u.cfg.Now()
	}
	return time.Now()
}

func (u *Updater) audit(ev string, fields map[string]any) {
	if u.cfg.Audit != nil {
		u.cfg.Audit(ev, fields)
	}
}

// jobFile 是写给独立更新进程的任务单（无任何秘密）。
type jobFile struct {
	Version    string `json:"version"`
	PkgDir     string `json:"pkgDir"` // 解包目录（含 install-upgrade.ps1 与 app\）
	InstallDir string `json:"installDir"`
	DataDir    string `json:"dataDir"`
	LaunchedAt string `json:"launchedAt"`
}

// ExecuteUpdate 实现 core.UpdateExecutor。同步段只做下载/验签/解包/
// 拉起更新进程；替换动作不在本进程内发生。任一步失败都返回 error，
// core 侧会记 update-launch-failed 审计且不消费信封 id（可重试）。
func (u *Updater) ExecuteUpdate(info core.UpdateInfo) error {
	u.mu.Lock()
	defer u.mu.Unlock()

	// 纵深复检：即使调用方绕过 core，执行体也再验一次白名单与指纹格式。
	if !core.AllowedUpdateURL(info.URL, u.cfg.ServerHost, u.cfg.ServerPort) {
		return errors.New("update url not allowed")
	}
	if !core.ValidSHA256Hex(info.SHA256) {
		return errors.New("update sha256 malformed")
	}
	workDir := filepath.Join(u.cfg.DataDir, "update-work")
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return fmt.Errorf("mkdir workdir: %w", err)
	}
	zipPath := filepath.Join(workDir, "pkg.zip")
	pkgDir := filepath.Join(workDir, "pkg")
	_ = os.RemoveAll(pkgDir)
	_ = os.Remove(zipPath)

	sum, err := u.download(info.URL, zipPath)
	if err != nil {
		return err
	}
	if !strings.EqualFold(sum, info.SHA256) {
		_ = os.Remove(zipPath)
		u.audit("update-hash-mismatch", map[string]any{"version": info.Version})
		return fmt.Errorf("sha256 mismatch: got %s want %s", sum, info.SHA256)
	}
	u.audit("update-downloaded", map[string]any{"version": info.Version, "sha256": sum})

	if err := unzipComponent(zipPath, pkgDir); err != nil {
		return err
	}
	for _, req := range []string{
		filepath.Join("app", "QFLockService.exe"),
		filepath.Join("app", "QFLockUI.exe"),
		filepath.Join("app", "qf-lockctl.exe"),
		filepath.Join("app", "qf-lockupdater.exe"),
		"install-upgrade.ps1",
	} {
		if st, err := os.Stat(filepath.Join(pkgDir, req)); err != nil || st.IsDir() {
			return fmt.Errorf("update package incomplete: missing %s", req)
		}
	}

	job := jobFile{
		Version:    info.Version,
		PkgDir:     pkgDir,
		InstallDir: u.cfg.InstallDir,
		DataDir:    u.cfg.DataDir,
		LaunchedAt: u.now().UTC().Format(time.RFC3339),
	}
	jobRaw, _ := json.MarshalIndent(job, "", "  ")
	jobPath := filepath.Join(workDir, "job.json")
	if err := os.WriteFile(jobPath, jobRaw, 0o600); err != nil {
		return fmt.Errorf("write job: %w", err)
	}
	helper := u.cfg.HelperPath
	if helper == "" {
		helper = filepath.Join(pkgDir, "app", "qf-lockupdater.exe")
	}
	if err := launchDetached(helper, jobPath); err != nil {
		return fmt.Errorf("launch updater: %w", err)
	}
	u.audit("update-launched", map[string]any{"version": info.Version})
	return nil
}

const maxPkgBytes = 256 << 20 // 组件包上限 256MB（现包约 7.4MB，留足余量）

func (u *Updater) download(rawURL, dst string) (string, error) {
	client := u.cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Minute}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("download: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download: http %d", resp.StatusCode)
	}
	f, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, maxPkgBytes+1))
	cerr := f.Close()
	if err != nil {
		_ = os.Remove(dst)
		return "", fmt.Errorf("download write: %w", err)
	}
	if cerr != nil {
		_ = os.Remove(dst)
		return "", cerr
	}
	if n > maxPkgBytes {
		_ = os.Remove(dst)
		return "", errors.New("update package too large")
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

const maxExtractBytes = 512 << 20

// unzipComponent 解包组件 zip。包内结构为单顶层目录
// （QFLock-Component-vX.Y.Z\...）；解包时剥掉顶层目录，把内容平铺到
// dst。防 zip-slip：任何越出 dst 的条目直接拒绝整次解包。
func unzipComponent(zipPath, dst string) error {
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("open zip: %w", err)
	}
	defer r.Close()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	dstAbs, _ := filepath.Abs(dst)
	var total int64
	for _, f := range r.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		parts := strings.SplitN(name, "/", 2)
		if len(parts) < 2 {
			continue // 顶层散文件不属于组件包结构，忽略
		}
		rel := parts[1]
		if rel == "" || strings.HasPrefix(rel, "../") || rel == ".." || filepath.IsAbs(rel) {
			return fmt.Errorf("zip entry escapes target: %s", f.Name)
		}
		target := filepath.Join(dstAbs, filepath.FromSlash(rel))
		if target != dstAbs && !strings.HasPrefix(target, dstAbs+string(os.PathSeparator)) {
			return fmt.Errorf("zip entry escapes target: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		total += int64(f.UncompressedSize64)
		if total > maxExtractBytes {
			return errors.New("update package extracts too large")
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(w, rc)
		rc.Close()
		cerr := w.Close()
		if err != nil {
			return err
		}
		if cerr != nil {
			return cerr
		}
	}
	return nil
}

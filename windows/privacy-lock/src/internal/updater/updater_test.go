package updater

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"qfremote/qflock/internal/core"
)

// buildPkgZip 造一只结构合法的组件包（单顶层目录，与正式包同布局）。
func buildPkgZip(t *testing.T, extra map[string]string) []byte {
	t.Helper()
	files := map[string]string{
		"app/QFLockService.exe":  "svc",
		"app/QFLockUI.exe":       "ui",
		"app/qf-lockctl.exe":     "ctl",
		"app/qf-lockupdater.exe": "upd",
		"install-upgrade.ps1":    "# upgrade",
		"install.ps1":            "# install",
	}
	for k, v := range extra {
		files[k] = v
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create("QFLock-Component-v9.9.9/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type rig struct {
	u       *Updater
	dataDir string
	srv     *httptest.Server
	zipBody []byte
	sha     string
}

func newRig(t *testing.T, body []byte) *rig {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	sum := sha256.Sum256(body)
	r := &rig{dataDir: t.TempDir(), srv: srv, zipBody: body, sha: hex.EncodeToString(sum[:])}
	host, port := hostPort(t, srv.URL)
	auditLog := core.NewAuditLog(filepath.Join(r.dataDir, "audit.log"))
	r.u = New(Config{
		InstallDir: t.TempDir(),
		DataDir:    r.dataDir,
		ServerHost: host,
		ServerPort: port,
		HTTPClient: srv.Client(),
		HelperPath: "/bin/true", // 拉起即成功退出，模拟更新进程已启动
		Audit:      auditLog.Write,
	})
	return r
}

func hostPort(t *testing.T, raw string) (string, int) {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	return u.Hostname(), port
}

func (r *rig) info() core.UpdateInfo {
	return core.UpdateInfo{Version: "9.9.9", URL: r.srv.URL + "/dl/pkg.zip", SHA256: r.sha}
}

// 全链：下载→SHA 对上→解包结构齐→job.json 写好→更新进程被拉起。
func TestExecuteUpdateHappyPath(t *testing.T) {
	r := newRig(t, buildPkgZip(t, nil))
	if err := r.u.ExecuteUpdate(r.info()); err != nil {
		t.Fatalf("ExecuteUpdate: %v", err)
	}
	work := filepath.Join(r.dataDir, "update-work")
	for _, p := range []string{
		filepath.Join(work, "pkg", "app", "QFLockService.exe"),
		filepath.Join(work, "pkg", "app", "qf-lockupdater.exe"),
		filepath.Join(work, "pkg", "install-upgrade.ps1"),
		filepath.Join(work, "job.json"),
	} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("expected %s: %v", p, err)
		}
	}
	raw, _ := os.ReadFile(filepath.Join(work, "job.json"))
	if !strings.Contains(string(raw), `"9.9.9"`) {
		t.Fatalf("job.json missing version: %s", raw)
	}
}

// 下载内容与信封指纹不符：拒绝、删包、不解包、不拉起。
func TestExecuteUpdateHashMismatch(t *testing.T) {
	r := newRig(t, buildPkgZip(t, nil))
	info := r.info()
	info.SHA256 = strings.Repeat("0", 64)
	if err := r.u.ExecuteUpdate(info); err == nil || !strings.Contains(err.Error(), "sha256 mismatch") {
		t.Fatalf("want sha256 mismatch error, got %v", err)
	}
	work := filepath.Join(r.dataDir, "update-work")
	if _, err := os.Stat(filepath.Join(work, "pkg.zip")); !os.IsNotExist(err) {
		t.Fatal("bad package must be deleted")
	}
	if _, err := os.Stat(filepath.Join(work, "job.json")); !os.IsNotExist(err) {
		t.Fatal("job.json must not exist after hash mismatch")
	}
}

// URL 不在白名单：执行体纵深复检直接拒绝（连下载都不发生）。
func TestExecuteUpdateURLRejected(t *testing.T) {
	r := newRig(t, buildPkgZip(t, nil))
	info := r.info()
	info.URL = "https://evil.example.com/dl/pkg.zip"
	if err := r.u.ExecuteUpdate(info); err == nil {
		t.Fatal("non-whitelist url must be rejected")
	}
}

// 包结构不全（缺 install-upgrade.ps1）：拒绝。
func TestExecuteUpdateIncompletePackage(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("QFLock-Component-v9.9.9/app/QFLockService.exe")
	_, _ = w.Write([]byte("svc"))
	_ = zw.Close()
	r := newRig(t, buf.Bytes())
	if err := r.u.ExecuteUpdate(r.info()); err == nil || !strings.Contains(err.Error(), "incomplete") {
		t.Fatalf("want incomplete error, got %v", err)
	}
}

// zip 路径穿越条目：整包拒绝。
func TestExecuteUpdateZipSlip(t *testing.T) {
	body := buildPkgZip(t, map[string]string{"../evil.txt": "x"})
	// buildPkgZip 的 key 拼在顶层目录后 → 条目名为 QFLock.../../evil.txt，
	// 剥顶层后是 ../evil.txt，必须被 unzipComponent 拒绝。
	r := newRig(t, body)
	if err := r.u.ExecuteUpdate(r.info()); err == nil || !strings.Contains(err.Error(), "escapes") {
		t.Fatalf("want escapes error, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(r.dataDir, "evil.txt")); !os.IsNotExist(err) {
		t.Fatal("zip-slip file must not be written")
	}
}

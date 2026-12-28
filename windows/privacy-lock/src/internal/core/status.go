package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// StatusSnapshot 是 status.json 的形态（WORKORDER §8）：控制端经
// MeshCentral 文件通道读取。字段白名单——绝不含哈希/密码/密钥材料
// （设备公钥是公开信息，除外）。测试有断言守护这一点。
type StatusSnapshot struct {
	Component        string       `json:"component"`
	Version          string       `json:"version"`
	State            LockState    `json:"state"`
	Fault            string       `json:"fault,omitempty"`
	FailCount        int          `json:"failCount"`
	LockoutUntil     *time.Time   `json:"lockoutUntil,omitempty"`
	ArmedAt          *time.Time   `json:"armedAt,omitempty"`
	ArmSource        string       `json:"armSource,omitempty"`
	OwnerUsername    string       `json:"ownerUsername"`
	NodeID           string       `json:"nodeId"`
	DevicePublicKey  string       `json:"devicePublicKey"`
	CaptureExclusion string       `json:"captureExclusion"`
	UpdatedAt        time.Time    `json:"updatedAt"`
	LastEvents       []AuditEvent `json:"lastEvents"`
}

func (e *Engine) Snapshot() StatusSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	return StatusSnapshot{
		Component:        "QFRemote 本机锁",
		Version:          e.cfg.ComponentVersion,
		State:            e.st.State,
		Fault:            e.st.Fault,
		FailCount:        e.st.FailCount,
		LockoutUntil:     e.st.LockoutUntil,
		ArmedAt:          e.st.ArmedAt,
		ArmSource:        e.st.ArmSource,
		OwnerUsername:    e.cfg.OwnerUsername,
		NodeID:           e.cfg.NodeID,
		DevicePublicKey:  e.devicePubPEM,
		CaptureExclusion: e.captureExclusion,
		UpdatedAt:        e.now().UTC(),
		LastEvents:       e.audit.Tail(10),
	}
}

// WriteStatusFile 把快照原子写到数据目录的 status.json。
func (e *Engine) WriteStatusFile(dir string) error {
	snap := e.Snapshot()
	data, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "status.json.tmp")
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "status.json"))
}

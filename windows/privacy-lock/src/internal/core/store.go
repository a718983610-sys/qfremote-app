package core

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// LockState 状态机只有两态（WORKORDER §2）。
type LockState string

const (
	StateOff    LockState = "Off"
	StateLocked LockState = "Locked"
)

// bootMarkerFailLimit 是 T8 落盘的标记：本次重启由「满 5 次」触发，
// 开机恢复时据此清零计数（T9）；普通重启无此标记，计数保留（T10）。
const bootMarkerFailLimit = "fail-limit-reboot"

// PersistedState 落盘的状态（DPAPI 保护后 Base64 存 state.dat）。
type PersistedState struct {
	Version              int        `json:"v"`
	State                LockState  `json:"state"`
	PwHash               *string    `json:"pwHash"`
	FailCount            int        `json:"failCount"`
	LockoutUntil         *time.Time `json:"lockoutUntil,omitempty"`
	ArmedAt              *time.Time `json:"armedAt,omitempty"`
	ArmID                string     `json:"armId,omitempty"`
	ArmSource            string     `json:"armSource,omitempty"`
	BootMarker           string     `json:"bootMarker,omitempty"`
	Fault                string     `json:"fault,omitempty"`
	ProcessedEnvelopeIDs []string   `json:"processedEnvelopeIds,omitempty"`
}

func freshState() *PersistedState {
	return &PersistedState{Version: 1, State: StateOff}
}

// Store 负责 state.dat 的原子读写与 .bak 轮换。
type Store struct {
	dir  string
	prot Protector
	mu   sync.Mutex
}

func NewStore(dir string, prot Protector) *Store { return &Store{dir: dir, prot: prot} }

func (s *Store) statePath() string { return filepath.Join(s.dir, "state.dat") }
func (s *Store) bakPath() string   { return filepath.Join(s.dir, "state.dat.bak") }

// LoadResult 区分「全新」「正常」「用备份恢复」「双坏故障」四种情形。
type LoadResult struct {
	State       *PersistedState
	Fresh       bool
	FromBackup  bool
	CorruptFault bool // 主备双坏：已按 T12 合成「锁定＋无哈希」故障态
}

func (s *Store) Load() (*LoadResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, err := s.loadOne(s.statePath()); err == nil {
		return &LoadResult{State: st}, nil
	} else if os.IsNotExist(unwrapErr(err)) {
		if _, statErr := os.Stat(s.bakPath()); os.IsNotExist(statErr) {
			return &LoadResult{State: freshState(), Fresh: true}, nil
		}
	}
	if st, err := s.loadOne(s.bakPath()); err == nil {
		return &LoadResult{State: st, FromBackup: true}, nil
	}
	// 主备双坏（且主文件存在过）：T12 故障态——锁定、无哈希、只能信封 reset 恢复。
	st := freshState()
	st.State = StateLocked
	st.Fault = "state-corrupt"
	return &LoadResult{State: st, CorruptFault: true}, nil
}

func unwrapErr(err error) error {
	for {
		u := errors.Unwrap(err)
		if u == nil {
			return err
		}
		err = u
	}
}

func (s *Store) loadOne(path string) (*PersistedState, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	cipher, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil {
		return nil, err
	}
	plain, err := s.prot.Unprotect(cipher)
	if err != nil {
		return nil, err
	}
	var st PersistedState
	if err := json.Unmarshal(plain, &st); err != nil {
		return nil, err
	}
	if st.State != StateOff && st.State != StateLocked {
		return nil, errors.New("invalid state value")
	}
	return &st, nil
}

// Save 原子落盘：写 tmp → 同步 → 旧文件轮换为 .bak → tmp 转正。
func (s *Store) Save(st *PersistedState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// 宿主漏建数据目录时自愈，避免静默写失败。
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	plain, err := json.Marshal(st)
	if err != nil {
		return err
	}
	cipher, err := s.prot.Protect(plain)
	if err != nil {
		return err
	}
	encoded := base64.StdEncoding.EncodeToString(cipher)
	tmp := s.statePath() + ".tmp"
	if err := os.WriteFile(tmp, []byte(encoded), 0o600); err != nil {
		return err
	}
	// 只有现行主文件本身完好时才轮换为 .bak；主文件已损坏时直接
	// 覆盖它，保住上一份好备份不被坏文件顶掉。
	if _, err := s.loadOne(s.statePath()); err == nil {
		_ = os.Rename(s.statePath(), s.bakPath())
	} else {
		_ = os.Remove(s.statePath())
	}
	return os.Rename(tmp, s.statePath())
}

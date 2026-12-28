package core

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
)

// Envelope 是控制侧下令的命令信封（WORKORDER §6）。
// 经 MeshCentral 文件通道落到被控机 inbox，runcommands 的
// `qf-lockctl apply` 只是无秘密的触发器；秘密只在 PwEnc 里，
// 以设备 RSA 公钥加密，服务器与命令日志都接触不到明文与哈希。
type Envelope struct {
	V         int         `json:"v"`
	ID        string      `json:"id"`
	Op        string      `json:"op"` // arm | reset | disarm | update
	NodeID    string      `json:"nodeId"`
	By        string      `json:"by"` // 下令账号（调度端已验机主，此处仅留痕）
	Review    *ReviewInfo `json:"review,omitempty"`
	IssuedAt  time.Time   `json:"issuedAt"`
	ExpiresAt time.Time   `json:"expiresAt"`
	PwEnc     string      `json:"pwEnc,omitempty"`  // Base64(RSA-OAEP-SHA256(新密码))
	Update    *UpdateInfo `json:"update,omitempty"` // op=update 时的目标包（见 update.go）
	Nonce     string      `json:"nonce"`
	Sig       string      `json:"sig"` // Base64(Ed25519 签名)，签名域见 SigningBytes
}

type ReviewInfo struct {
	Reviewer string    `json:"reviewer"`
	At       time.Time `json:"at"`
}

// signingPayload 是参与签名的规范形态（不含 Sig 字段；字段顺序由
// 结构体声明顺序固定，调度端与设备端共用同一定义）。
type signingPayload struct {
	V         int         `json:"v"`
	ID        string      `json:"id"`
	Op        string      `json:"op"`
	NodeID    string      `json:"nodeId"`
	By        string      `json:"by"`
	Review    *ReviewInfo `json:"review,omitempty"`
	IssuedAt  time.Time   `json:"issuedAt"`
	ExpiresAt time.Time   `json:"expiresAt"`
	PwEnc     string      `json:"pwEnc,omitempty"`
	Update    *UpdateInfo `json:"update,omitempty"`
	Nonce     string      `json:"nonce"`
}

func (e *Envelope) SigningBytes() ([]byte, error) {
	return json.Marshal(signingPayload{
		V: e.V, ID: e.ID, Op: e.Op, NodeID: e.NodeID, By: e.By,
		Review: e.Review, IssuedAt: e.IssuedAt, ExpiresAt: e.ExpiresAt,
		PwEnc: e.PwEnc, Update: e.Update, Nonce: e.Nonce,
	})
}

func (e *Envelope) VerifySignature(pub ed25519.PublicKey) bool {
	if len(pub) != ed25519.PublicKeySize {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(e.Sig)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	msg, err := e.SigningBytes()
	if err != nil {
		return false
	}
	return ed25519.Verify(pub, msg, sig)
}

// Sign 由调度工具调用（设备端只验不签，此方法供工具与测试共用）。
func (e *Envelope) Sign(priv ed25519.PrivateKey) error {
	msg, err := e.SigningBytes()
	if err != nil {
		return err
	}
	e.Sig = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, msg))
	return nil
}

func (e *Envelope) DecryptPassword(priv *rsa.PrivateKey) (string, error) {
	if e.PwEnc == "" {
		return "", errors.New("envelope carries no password")
	}
	ct, err := base64.StdEncoding.DecodeString(e.PwEnc)
	if err != nil {
		return "", err
	}
	pt, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, priv, ct, nil)
	if err != nil {
		return "", err
	}
	return string(pt), nil
}

// EncryptPassword 供调度工具与测试使用。
func EncryptPassword(pub *rsa.PublicKey, password string) (string, error) {
	ct, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, pub, []byte(password), nil)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(ct), nil
}

// ProcessEnvelope 是信封落地的唯一入口（WORKORDER §6）。
// 校验顺序：签名 → 时效 → 重放 → 节点 → 分发处理。
// 远程坏信封一律不计入失败计数（防「发坏包逼重启」的攻击面）。
func (e *Engine) ProcessEnvelope(env *Envelope, devPriv *rsa.PrivateKey, dispPub ed25519.PublicKey) Result {
	defer e.fireChange() // remember() 的落盘也要触发宿主刷新；返回时已无持锁路径
	e.mu.Lock()
	// 重放先查（持锁读状态），其余校验无状态先行。
	for _, id := range e.st.ProcessedEnvelopeIDs {
		if id == env.ID {
			e.mu.Unlock()
			e.audit.Write("envelope-rejected", map[string]any{"reason": "replay", "id": env.ID})
			return e.result(CodeEnvelopeReplay, false)
		}
	}
	e.mu.Unlock()

	if env.V != 1 || !env.VerifySignature(dispPub) {
		e.audit.Write("envelope-rejected", map[string]any{"reason": "bad-signature", "id": env.ID})
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeEnvelopeInvalid, false)
	}
	now := e.now()
	if now.After(env.ExpiresAt) || now.Before(env.IssuedAt.Add(-2*time.Minute)) {
		e.audit.Write("envelope-rejected", map[string]any{"reason": "expired", "id": env.ID})
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeEnvelopeExpired, false)
	}
	if e.cfg.NodeID != "" && env.NodeID != e.cfg.NodeID {
		e.audit.Write("envelope-rejected", map[string]any{"reason": "node-mismatch", "id": env.ID})
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeEnvelopeInvalid, false)
	}

	remember := func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		ids := append(e.st.ProcessedEnvelopeIDs, env.ID)
		if len(ids) > 64 {
			ids = ids[len(ids)-64:]
		}
		e.st.ProcessedEnvelopeIDs = ids
		_ = e.save()
	}
	// 注意：Arm/Disarm/ResetPassword 各自持锁；这里不持锁调用。
	switch env.Op {
	case "update":
		r := e.processUpdate(env)
		if r.OK {
			remember()
		}
		return r
	case "disarm":
		r := e.Disarm(env.By)
		if r.OK {
			remember()
		}
		return r
	case "arm", "reset":
		pw, err := env.DecryptPassword(devPriv)
		if err != nil {
			e.audit.Write("envelope-rejected", map[string]any{"reason": "decrypt-failed", "id": env.ID})
			e.mu.Lock()
			defer e.mu.Unlock()
			return e.result(CodeEnvelopeInvalid, false)
		}
		defer ZeroBytes([]byte(pw))
		var r Result
		if env.Op == "arm" {
			r = e.Arm(pw, env.By, env.ID)
		} else if env.Review != nil {
			r = e.ResetPassword(pw, "manual-reset", map[string]any{"by": env.By, "reviewer": env.Review.Reviewer, "id": env.ID})
		} else {
			r = e.ResetPassword(pw, "remote-reset", map[string]any{"by": env.By, "id": env.ID})
		}
		if r.OK {
			remember()
		}
		return r
	default:
		e.audit.Write("envelope-rejected", map[string]any{"reason": "unknown-op", "id": env.ID})
		e.mu.Lock()
		defer e.mu.Unlock()
		return e.result(CodeEnvelopeInvalid, false)
	}
}

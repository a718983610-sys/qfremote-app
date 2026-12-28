// qflock-dispatch 是站长侧的调度工具（不进被控端组件包）。
//
// 它做的事只有一件：把「上锁/重设/关锁」做成一张签名信封。
// 投递与触发全部走 MeshCentral 现成机制（Upload 文件通道＋
// RunCommand），本工具不直连被控机、不发明新通道。
//
// 机主核对在这里强制执行（WORKORDER §6）：非人工审核的信封，
// --by 必须与 status.json 里登记的机主一致，否则拒绝生成；
// 人工审核信封必须带 --reviewer（审核人账号），有效期 30 分钟。
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/term"

	"qfremote/qflock/internal/core"
)

func fatal(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "拒绝/错误："+format+"\n", a...)
	os.Exit(1)
}

func cmdKeygen(args []string) {
	fs := flag.NewFlagSet("keygen", flag.ExitOnError)
	out := fs.String("out", ".", "输出目录")
	_ = fs.Parse(args)
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		fatal("%v", err)
	}
	privPath := filepath.Join(*out, "dispatcher-ed25519.key")
	pubPath := filepath.Join(*out, "dispatcher-pubkey.txt")
	if _, err := os.Stat(privPath); err == nil {
		fatal("密钥已存在于 %s，不覆盖（如需轮换请先移走旧钥并同步更新各机安装清单）", privPath)
	}
	if err := os.WriteFile(privPath, []byte(base64.StdEncoding.EncodeToString(priv)), 0o600); err != nil {
		fatal("%v", err)
	}
	if err := os.WriteFile(pubPath, []byte(base64.StdEncoding.EncodeToString(pub)), 0o644); err != nil {
		fatal("%v", err)
	}
	fmt.Printf("调度私钥：%s（站长保管，不进任何被控机）\n调度公钥：%s（写进被控机安装清单 dispatcher-pubkey.txt）\n", privPath, pubPath)
}

func loadPriv(path string) ed25519.PrivateKey {
	raw, err := os.ReadFile(path)
	if err != nil {
		fatal("读调度私钥：%v", err)
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(key) != ed25519.PrivateKeySize {
		fatal("调度私钥格式不对（应为 Base64 的 Ed25519 私钥）")
	}
	return ed25519.PrivateKey(key)
}

func cmdMake(args []string) {
	fs := flag.NewFlagSet("make", flag.ExitOnError)
	keyPath := fs.String("key", "", "调度私钥文件（keygen 生成）")
	op := fs.String("op", "", "arm | reset | disarm | update")
	upVersion := fs.String("version", "", "update 必填：目标组件版本，如 2.0.3")
	upURL := fs.String("url", "", "update 必填：组件包下载地址（自家来源）")
	upSHA := fs.String("sha256", "", "update 必填：组件包 SHA256（64 位十六进制）")
	statusPath := fs.String("status", "", "被控机 status.json（先经 MeshCtrl Download 取回）")
	node := fs.String("node", "", "节点 id（缺省读 status.json）")
	by := fs.String("by", "", "下令的 QFRemote 账号")
	pubFile := fs.String("device-pubkey", "", "设备 RSA 公钥 PEM（缺省读 status.json）")
	pwFlag := fs.String("password", "", "新锁屏密码（arm/reset 必需；不给则交互输入，不回显）")
	manual := fs.Bool("manual-review", false, "人工审核重设（仅 reset）")
	reviewer := fs.String("reviewer", "", "审核人账号（人工审核必填）")
	out := fs.String("out", "", "信封输出文件（缺省 env-<id>.json）")
	_ = fs.Parse(args)

	if *keyPath == "" || (*op != "arm" && *op != "reset" && *op != "disarm" && *op != "update") {
		fatal("用法：make --key 私钥 --op arm|reset|disarm|update --status status.json --by 账号 [--password 新密码] [--manual-review --reviewer 审核人] [--version V --url U --sha256 H（update 必填）]")
	}
	if *op == "update" {
		if *upVersion == "" || *upURL == "" || !core.ValidSHA256Hex(*upSHA) {
			fatal("update 信封必须给齐 --version / --url / --sha256（64 位十六进制）")
		}
		if _, err := core.CompareVersions(*upVersion, "0"); err != nil {
			fatal("--version 格式不对：%v", err)
		}
	}
	if *by == "" {
		fatal("--by 必填（下令账号要进审计）")
	}
	if *manual && *op != "reset" {
		fatal("人工审核只用于 reset")
	}
	if *manual && *reviewer == "" {
		fatal("人工审核必须填 --reviewer")
	}

	var snap *core.StatusSnapshot
	if *statusPath != "" {
		raw, err := os.ReadFile(*statusPath)
		if err != nil {
			fatal("读 status.json：%v", err)
		}
		snap = &core.StatusSnapshot{}
		if err := json.Unmarshal(raw, snap); err != nil {
			fatal("status.json 解析失败：%v", err)
		}
	}
	nodeID := *node
	var pubPEM string
	if snap != nil {
		if nodeID == "" {
			nodeID = snap.NodeID
		}
		pubPEM = snap.DevicePublicKey
		// —— 机主核对（强制）——
		if !*manual {
			if !strings.EqualFold(strings.TrimSpace(*by), strings.TrimSpace(snap.OwnerUsername)) {
				fatal("下令账号 %q 与该机登记机主 %q 不一致，拒绝生成（人工审核请走 --manual-review）", *by, snap.OwnerUsername)
			}
		}
	} else {
		fmt.Fprintln(os.Stderr, "警告：未给 --status，无法自动核对机主与节点，请人工确认无误。")
	}
	if nodeID == "" {
		fatal("节点 id 未知（--node 或 --status 至少给一个）")
	}
	if *pubFile != "" {
		raw, err := os.ReadFile(*pubFile)
		if err != nil {
			fatal("读设备公钥：%v", err)
		}
		pubPEM = string(raw)
	}

	env := &core.Envelope{
		V: 1, Op: *op, NodeID: nodeID, By: *by,
		IssuedAt: time.Now().UTC(),
	}
	idb := make([]byte, 8)
	_, _ = rand.Read(idb)
	env.ID = "env-" + hex.EncodeToString(idb)
	nb := make([]byte, 16)
	_, _ = rand.Read(nb)
	env.Nonce = base64.StdEncoding.EncodeToString(nb)

	ttl := 10 * time.Minute // arm/reset 常规时效（WORKORDER §6）
	if *op == "disarm" || *manual || *op == "update" {
		ttl = 30 * time.Minute
	}
	if *op == "update" {
		// 下载坐标进签名域，组件端还会再验版本门与地址白名单。
		env.Update = &core.UpdateInfo{Version: *upVersion, URL: *upURL, SHA256: *upSHA}
	}
	env.ExpiresAt = env.IssuedAt.Add(ttl)
	if *manual {
		env.Review = &core.ReviewInfo{Reviewer: *reviewer, At: env.IssuedAt}
	}

	if *op == "arm" || *op == "reset" {
		if pubPEM == "" {
			fatal("设备公钥未知（--status 或 --device-pubkey 至少给一个）")
		}
		pub, err := core.ParsePublicKeyPEM(pubPEM)
		if err != nil {
			fatal("设备公钥解析失败：%v", err)
		}
		pw := *pwFlag
		if pw == "" {
			fmt.Fprint(os.Stderr, "输入要设置的新锁屏密码：")
			b, err := term.ReadPassword(int(os.Stdin.Fd()))
			fmt.Fprintln(os.Stderr)
			if err != nil {
				fatal("读密码失败：%v", err)
			}
			pw = string(b)
		}
		if pw == "" {
			fatal("密码不能为空")
		}
		enc, err := core.EncryptPassword(pub, pw)
		if err != nil {
			fatal("加密失败：%v", err)
		}
		env.PwEnc = enc
	}

	if err := env.Sign(loadPriv(*keyPath)); err != nil {
		fatal("签名失败：%v", err)
	}
	outPath := *out
	if outPath == "" {
		outPath = env.ID + ".json"
	}
	raw, _ := json.MarshalIndent(env, "", "  ")
	if err := os.WriteFile(outPath, raw, 0o644); err != nil {
		fatal("写信封：%v", err)
	}
	fmt.Printf("信封已生成：%s（op=%s，有效至 %s）\n\n", outPath, env.Op, env.ExpiresAt.Format(time.RFC3339))
	fmt.Println("在本机（装了 MeshCtrl 的环境）依次执行（--url/--loginuser/--loginpass 换成站长自己的连接参数）：")
	fmt.Printf("  MeshCtrl Upload --url wss://<服务器:端口> --loginuser <账号> --loginpass <密码> --id '%s' --file %s --target \"C:\\ProgramData\\QFRemote\\Lock\\inbox\"\n", nodeID, filepath.Base(outPath))
	fmt.Printf("  MeshCtrl RunCommand --url wss://<服务器:端口> --loginuser <账号> --loginpass <密码> --id '%s' --run \"\\\"C:\\Program Files\\QFRemote\\Lock\\qf-lockctl.exe\\\" apply\"\n", nodeID)
	fmt.Println("\n核对结果：稍后用 MeshCtrl Download 取回 C:\\ProgramData\\QFRemote\\Lock\\status.json 看 state 与 lastEvents。")
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "用法：qflock-dispatch <keygen|make> ...")
		os.Exit(1)
	}
	switch os.Args[1] {
	case "keygen":
		cmdKeygen(os.Args[2:])
	case "make":
		cmdMake(os.Args[2:])
	default:
		fatal("未知子命令 %q", os.Args[1])
	}
}

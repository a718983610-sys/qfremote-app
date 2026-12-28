//go:build windows

// QFRemote host companion: real injectInput + independent ACK + signed
// executed receipt. Candidate only (2026-12-28): not built, not deployed.
// ACK means "op received", never "executed". executed is sent only after
// SendInput returns the full event count. Signing mirrors
// server/assistbridge/src/host-receipt.js (HMAC-SHA256 over JSON parts).
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32        = syscall.NewLazyDLL("user32.dll")
	procSendInput = user32.NewProc("SendInput")
)

const (
	inputMouse    = 0
	inputKeyboard = 1

	mouseMove     = 0x0001
	mouseLeftDown = 0x0002
	mouseLeftUp   = 0x0004
	mouseWheel    = 0x0800
	mouseAbsolute = 0x8000

	keyUp      = 0x0002
	keyUnicode = 0x0004
)

type mouseInput struct {
	Dx, Dy      int32
	MouseData   uint32
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
}

type keybdInput struct {
	WVk         uint16
	WScan       uint16
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
}

// input mirrors Win32 INPUT (type + union padded to mouseInput size).
type input struct {
	Type uint32
	_    uint32
	Mi   mouseInput
}

func sendInputs(ins []input) (int, error) {
	if len(ins) == 0 {
		return 0, fmt.Errorf("no-inputs")
	}
	n, _, err := procSendInput.Call(
		uintptr(len(ins)),
		uintptr(unsafe.Pointer(&ins[0])),
		unsafe.Sizeof(input{}),
	)
	if int(n) != len(ins) {
		return int(n), fmt.Errorf("sendinput-short:%d/%d:%v", n, len(ins), err)
	}
	return int(n), nil
}

func absCoord(v, extent int) int32 {
	if extent <= 1 {
		return 0
	}
	if v < 0 {
		v = 0
	}
	if v >= extent {
		v = extent - 1
	}
	return int32(v * 65535 / (extent - 1))
}

// HostOp is the qfHostOp payload from kvm.requestHostOp.
type HostOp struct {
	Type       string `json:"type"`
	OpID       string `json:"opId"`
	Kind       string `json:"kind"`
	X          int    `json:"x"`
	Y          int    `json:"y"`
	Code       *int   `json:"code"`
	DeltaY     int    `json:"deltaY"`
	Steps      int    `json:"steps"`
	SessionID  string `json:"sessionId"`
	Generation int    `json:"generation"`
	Nonce      string `json:"nonce"`
}

// injectInput performs the real injection. executed=true only when
// SendInput accepted every event; anything else is rejected with reason.
func injectInput(op HostOp, screenW, screenH int) (bool, string) {
	move := input{Type: inputMouse, Mi: mouseInput{
		Dx: absCoord(op.X, screenW), Dy: absCoord(op.Y, screenH),
		DwFlags: mouseMove | mouseAbsolute,
	}}
	switch op.Kind {
	case "move":
		_, err := sendInputs([]input{move})
		if err != nil {
			return false, err.Error()
		}
	case "click", "down", "up":
		ins := []input{move}
		if op.Kind != "up" {
			ins = append(ins, input{Type: inputMouse, Mi: mouseInput{DwFlags: mouseLeftDown}})
		}
		if op.Kind != "down" {
			ins = append(ins, input{Type: inputMouse, Mi: mouseInput{DwFlags: mouseLeftUp}})
		}
		if _, err := sendInputs(ins); err != nil {
			return false, err.Error()
		}
	case "wheel":
		delta := op.DeltaY
		if delta == 0 && op.Steps != 0 {
			delta = op.Steps * 120
		}
		if delta == 0 {
			return false, "wheel-zero-delta"
		}
		wheel := input{Type: inputMouse, Mi: mouseInput{
			MouseData: uint32(int32(delta)), DwFlags: mouseWheel,
		}}
		if _, err := sendInputs([]input{move, wheel}); err != nil {
			return false, err.Error()
		}
	case "tap", "key":
		if op.Code == nil || *op.Code <= 0 || *op.Code > 0xFF {
			return false, "bad-vk"
		}
		vk := uint16(*op.Code)
		down := input{Type: inputKeyboard}
		*(*keybdInput)(unsafe.Pointer(&down.Mi)) = keybdInput{WVk: vk}
		up := input{Type: inputKeyboard}
		*(*keybdInput)(unsafe.Pointer(&up.Mi)) = keybdInput{WVk: vk, DwFlags: keyUp}
		if _, err := sendInputs([]input{down, up}); err != nil {
			return false, err.Error()
		}
	default:
		return false, "unknown-kind"
	}
	return true, "ok"
}

func signParts(key []byte, parts []interface{}) string {
	body, _ := json.Marshal(parts)
	mac := hmac.New(sha256.New, key)
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}

// handleOp emits the independent ACK first, then injects, then emits the
// signed executed/rejected receipt. emit is the relay send supplied by the
// companion's transport; a failed emit never upgrades the status.
func handleOp(op HostOp, key []byte, screenW, screenH int, emit func(map[string]interface{}) bool) {
	now := time.Now().UnixMilli()
	ack := map[string]interface{}{
		"qfHostAck": true, "opId": op.OpID, "sessionId": op.SessionID,
		"generation": op.Generation, "nonce": op.Nonce, "ackedAtMs": now,
		"signature": signParts(key, []interface{}{
			"ack", op.OpID, op.SessionID, op.Generation, op.Nonce, now,
		}),
	}
	emit(ack)

	executed, resultCode := injectInput(op, screenW, screenH)
	at := time.Now().UnixMilli()
	receipt := map[string]interface{}{
		"qfHostReceipt": true, "opId": op.OpID, "sessionId": op.SessionID,
		"generation": op.Generation, "nonce": op.Nonce,
		"executed": executed, "executedAtMs": at, "resultCode": resultCode,
		"host": true, "accepted": executed,
		"status": map[bool]string{true: "executed", false: "rejected"}[executed],
		"signature": signParts(key, []interface{}{
			"receipt", op.OpID, op.SessionID, op.Generation, op.Nonce,
			executed, at, resultCode,
		}),
	}
	emit(receipt)
}

// main is a build-verification entry only: transport wiring (relay receive,
// session-key delivery via LEA) is not landed yet, so the companion refuses
// to run standalone rather than pretending to be loaded.
func main() {
	fmt.Println("qf-host-companion: transport not wired; candidate build only")
}

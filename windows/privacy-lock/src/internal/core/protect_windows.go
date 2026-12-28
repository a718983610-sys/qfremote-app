//go:build windows

package core

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// dpapiProtector：Windows DPAPI 机器级保护（CRYPTPROTECT_LOCAL_MACHINE）。
// 状态文件被拷到别的机器也解不开；本机也只有能读到数据目录的人
// （SYSTEM/管理员）才有机会调用解密——与目录 ACL 叠加。
type dpapiProtector struct{}

func NewMachineProtector() (Protector, error) { return dpapiProtector{}, nil }

var (
	crypt32           = windows.NewLazySystemDLL("crypt32.dll")
	procCryptProtect  = crypt32.NewProc("CryptProtectData")
	procCryptUnprot   = crypt32.NewProc("CryptUnprotectData")
	procLocalFree     = windows.NewLazySystemDLL("kernel32.dll").NewProc("LocalFree")
)

type dataBlob struct {
	cbData uint32
	pbData *byte
}

func dpapiRun(proc *windows.LazyProc, in []byte) ([]byte, error) {
	var inBlob, outBlob dataBlob
	if len(in) > 0 {
		inBlob.cbData = uint32(len(in))
		inBlob.pbData = &in[0]
	}
	// flags: CRYPTPROTECT_LOCAL_MACHINE(0x4) | CRYPTPROTECT_UI_FORBIDDEN(0x1)
	r, _, callErr := proc.Call(
		uintptr(unsafe.Pointer(&inBlob)),
		0, 0, 0, 0,
		uintptr(0x1|0x4),
		uintptr(unsafe.Pointer(&outBlob)),
	)
	if r == 0 {
		return nil, fmt.Errorf("dpapi call failed: %v", callErr)
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(outBlob.pbData)))
	out := make([]byte, outBlob.cbData)
	copy(out, unsafe.Slice(outBlob.pbData, outBlob.cbData))
	return out, nil
}

func (dpapiProtector) Protect(plain []byte) ([]byte, error)   { return dpapiRun(procCryptProtect, plain) }
func (dpapiProtector) Unprotect(cipher []byte) ([]byte, error) { return dpapiRun(procCryptUnprot, cipher) }

//go:build windows

// Package pipewin 是 QFRemote 本机锁专用的命名管道小层：
// 服务端带显式 SDDL（不依赖系统默认 DACL），客户端带等待重试。
// 只实现本项目需要的字节流双工管道，不做通用网络库。
package pipewin

import (
	"errors"
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	pipeAccessDuplex       = 0x00000003
	pipeWait               = 0x00000000
	pipeReadmodeByte       = 0x00000000
	pipeTypeByte           = 0x00000000
	pipeUnlimitedInstances = 255
	errorPipeBusy          = 231
)

// Conn 是一条已连接的管道（os.File 包装同步句柄，读写阻塞当前 goroutine）。
type Conn struct {
	f *os.File
	h windows.Handle
}

func (c *Conn) Read(b []byte) (int, error)  { return c.f.Read(b) }
func (c *Conn) Write(b []byte) (int, error) { return c.f.Write(b) }
func (c *Conn) Close() error                { return c.f.Close() }

// Listener 持有首个管道实例与安全描述符（防 GC 回收）。
type Listener struct {
	addr string
	sa   *windows.SecurityAttributes
	sd   *windows.SECURITY_DESCRIPTOR
	h    windows.Handle // 待 accept 的实例
}

func securityAttributesFromSDDL(sddl string) (*windows.SecurityAttributes, *windows.SECURITY_DESCRIPTOR, error) {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return nil, nil, err
	}
	sa := &windows.SecurityAttributes{
		Length:             uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
		SecurityDescriptor: sd,
	}
	return sa, sd, nil
}

func createInstance(addr string, sa *windows.SecurityAttributes) (windows.Handle, error) {
	name, err := windows.UTF16PtrFromString(addr)
	if err != nil {
		return 0, err
	}
	return windows.CreateNamedPipe(name,
		pipeAccessDuplex, pipeTypeByte|pipeReadmodeByte|pipeWait,
		pipeUnlimitedInstances, 64*1024, 64*1024, 0, sa)
}

// Listen 创建带指定 SDDL 的管道监听器。
func Listen(addr, sddl string) (*Listener, error) {
	sa, sd, err := securityAttributesFromSDDL(sddl)
	if err != nil {
		return nil, err
	}
	h, err := createInstance(addr, sa)
	if err != nil {
		return nil, err
	}
	return &Listener{addr: addr, sa: sa, sd: sd, h: h}, nil
}

// Accept 阻塞等待一个客户端；返回 conn 后立即备好下一个实例。
func (l *Listener) Accept() (*Conn, error) {
	if l.h == 0 {
		h, err := createInstance(l.addr, l.sa)
		if err != nil {
			return nil, err
		}
		l.h = h
	}
	h := l.h
	l.h = 0
	err := windows.ConnectNamedPipe(h, nil)
	if err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
		_ = windows.CloseHandle(h)
		return nil, err
	}
	return &Conn{f: os.NewFile(uintptr(h), l.addr), h: h}, nil
}

func (l *Listener) Close() error {
	if l.h != 0 {
		return windows.CloseHandle(l.h)
	}
	return nil
}

// DialTimeout 在超时内重试连接（等待管道实例空闲）。
func DialTimeout(addr string, timeout time.Duration) (*Conn, error) {
	deadline := time.Now().Add(timeout)
	name, err := windows.UTF16PtrFromString(addr)
	if err != nil {
		return nil, err
	}
	for {
		h, err := windows.CreateFile(name,
			windows.GENERIC_READ|windows.GENERIC_WRITE,
			0, nil, windows.OPEN_EXISTING, 0, 0)
		if err == nil {
			return &Conn{f: os.NewFile(uintptr(h), addr), h: h}, nil
		}
		if time.Now().After(deadline) {
			return nil, err
		}
		// 实例都在忙：稍等再试（UI/ctl 都是低频调用）。
		time.Sleep(200 * time.Millisecond)
	}
}

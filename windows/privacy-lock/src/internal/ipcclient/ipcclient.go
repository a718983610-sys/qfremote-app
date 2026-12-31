// Package ipcclient 是 QFLockUI 专用的命名管道客户端（单飞＋超时＋
// 自动复位），为根治锁屏 UI「未响应」而建（组件 2.0.2）。
//
// 旧实现的毛病（2.0.1 及以前，main_windows.go 手写管道层）：
//
//   - asyncRequest 在 UI 线程（窗口过程里）先抢 pipeMu，而工作协程
//     在整个 pipeRequest 期间持同一把锁——其中包括最长 3 秒的拨号
//     重试与无期限的阻塞读（bufio.ReadBytes 没有任何 deadline）。
//     于是 1.5 秒一次的状态轮询只要撞上任何在途请求（hello 拨号、
//     解锁的 Argon2 校验、找回的服务器验密），UI 线程就被 mutex 堵
//     在窗口过程里，消息循环停转数秒，Windows 弹出「未响应」。
//   - 阻塞读没有超时：服务不回话时请求可以永远挂住，后续请求全排队。
//
// 本包的纪律：
//
//   - 调用方线程（UI 线程）只做一次原子 CAS 抢占单飞位，立即返回，
//     永不等待任何锁、任何 I/O。
//   - 全部 I/O 在工作协程里串行完成（ioMu 只在工作协程之间争）；
//     请求带硬超时，超时即关连接打断阻塞读——连接状态放在原子
//     指针里，关连接不需要抢 ioMu（否则正阻塞在读上的协程握着
//     ioMu，复位方永远等不到锁，超时本身就会死锁；此坑有测试守护）。
//   - 结果经构造时给的回调在工作协程里送出，调用方负责投递回 UI 线程。
package ipcclient

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"qfremote/qflock/internal/core"
)

// Transport 是一条已连接的双向字节流（生产实现为 pipewin.Conn）。
type Transport interface {
	io.Reader
	io.Writer
	Close() error
}

// DialFunc 建立一条新连接（内部可自带拨号超时/重试）。
type DialFunc func() (Transport, error)

// ResultFunc 收到一条请求的应答时在工作协程里被调用。
// isStatus 区分状态轮询与操作请求（与旧 pending 双槽语义一致）。
type ResultFunc func(resp *core.IPCResponse, isStatus bool)

// connState 是一条已连接管道及其读缓冲（绑定关系不可变，整体换）。
type connState struct {
	conn Transport
	rd   *bufio.Reader
}

// Client 是单飞管道客户端：同一时刻至多一条请求在途，
// 忙时新请求直接丢弃（状态轮询天然可丢，操作请求由 UI 状态保证不连发）。
type Client struct {
	dial     DialFunc
	onResult ResultFunc

	inflight atomic.Bool

	ioMu  sync.Mutex // 只在工作协程里持有，调用方线程永不触碰
	state atomic.Pointer[connState]
}

// New 建一个客户端。onResult 可为 nil（只用 Do 的同步调用方）。
func New(dial DialFunc, onResult ResultFunc) *Client {
	return &Client{dial: dial, onResult: onResult}
}

// CallAsync 非阻塞发起一条请求：抢不到单飞位返回 false（已丢弃），
// 抢到后立即返回 true，结果异步经 onResult 送出（出错/超时不送出，
// 与旧行为一致：UI 靠下一次状态轮询对账）。
// 本方法只做原子操作，永不阻塞调用方——这是它存在的全部理由。
func (c *Client) CallAsync(req core.IPCRequest, isStatus bool, timeout time.Duration) bool {
	if !c.inflight.CompareAndSwap(false, true) {
		return false
	}
	go func() {
		defer c.inflight.Store(false)
		resp, err := c.do(req, timeout)
		if err == nil && c.onResult != nil {
			c.onResult(resp, isStatus)
		}
	}()
	return true
}

// Do 在调用方协程里同步执行一条请求（带硬超时），供 hello
// 这类本就在工作协程里的调用方使用；不占单飞位（hello 与轮询
// 的并发由内部 ioMu 串行化，与旧实现的 pipeMu 语义相同——区别是
// 这把锁只在工作协程之间争，永不出现在 UI 线程上）。
func (c *Client) Do(req core.IPCRequest, timeout time.Duration) (*core.IPCResponse, error) {
	return c.do(req, timeout)
}

// do 执行请求并强制超时：超时后关连接打断阻塞读，连接复位，
// 下次请求重新拨号。内部 roundTrip 协程靠缓冲通道回收，不泄漏成阻塞源。
func (c *Client) do(req core.IPCRequest, timeout time.Duration) (*core.IPCResponse, error) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	type outcome struct {
		resp *core.IPCResponse
		err  error
	}
	done := make(chan outcome, 1)
	go func() {
		resp, err := c.roundTrip(req)
		done <- outcome{resp, err}
	}()
	select {
	case o := <-done:
		return o.resp, o.err
	case <-time.After(timeout):
		c.resetConn()
		return nil, errors.New("ipcclient: request timed out")
	}
}

// roundTrip 在 ioMu 保护下串行使用唯一连接：拨号（首次/复位后）→
// 写一行 JSON → 读一行 JSON。任何错误都复位连接，避免半坏连接
// 被下一次请求接着用。注意 ioMu 只串行化 I/O 本身；关连接走
// resetConn 的原子路径，不依赖 ioMu（否则超时打断会死锁）。
func (c *Client) roundTrip(req core.IPCRequest) (*core.IPCResponse, error) {
	c.ioMu.Lock()
	defer c.ioMu.Unlock()
	st := c.state.Load()
	if st == nil {
		conn, err := c.dial()
		if err != nil {
			return nil, err
		}
		st = &connState{conn: conn, rd: bufio.NewReader(conn)}
		c.state.Store(st)
	}
	data, _ := json.Marshal(req)
	if _, err := st.conn.Write(append(data, '\n')); err != nil {
		c.dropState(st)
		return nil, err
	}
	line, err := st.rd.ReadBytes('\n')
	if err != nil {
		c.dropState(st)
		return nil, err
	}
	var resp core.IPCResponse
	if err := json.Unmarshal(line, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// dropState 若当前连接还是 st 就摘掉并关闭（已被复位方换走则不动）。
func (c *Client) dropState(st *connState) {
	if c.state.CompareAndSwap(st, nil) {
		_ = st.conn.Close()
	}
}

// resetConn 摘掉并关闭当前连接（若有）：既用于超时打断阻塞读，
// 也使下一次请求必然重新拨号。全程只碰原子指针，不抢 ioMu。
func (c *Client) resetConn() {
	if st := c.state.Swap(nil); st != nil {
		_ = st.conn.Close()
	}
}

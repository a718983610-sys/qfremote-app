package ipcclient

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"qfremote/qflock/internal/core"
)

// —— 假传输层 ——

// echoTransport：读一行请求，回一行固定应答（可带人为延迟）。
type echoTransport struct {
	delay  time.Duration
	closed atomic.Bool
	buf    strings.Builder
	pend   string
}

func (t *echoTransport) Write(p []byte) (int, error) {
	if t.closed.Load() {
		return 0, errors.New("closed")
	}
	t.buf.Write(p)
	if strings.Contains(string(p), "\n") {
		resp, _ := json.Marshal(core.IPCResponse{OK: true, Code: core.CodeOK, State: "Locked"})
		t.pend = string(resp) + "\n"
	}
	return len(p), nil
}

func (t *echoTransport) Read(p []byte) (int, error) {
	if t.delay > 0 {
		time.Sleep(t.delay)
		t.delay = 0
	}
	for t.pend == "" {
		if t.closed.Load() {
			return 0, errors.New("closed")
		}
		time.Sleep(time.Millisecond)
	}
	n := copy(p, t.pend)
	t.pend = t.pend[n:]
	return n, nil
}

func (t *echoTransport) Close() error { t.closed.Store(true); return nil }

// stuckTransport：Read 永远阻塞，直到 Close 被调用（模拟服务不回话）。
type stuckTransport struct {
	closedCh chan struct{}
	once     sync.Once
	closed   atomic.Bool
}

func newStuckTransport() *stuckTransport { return &stuckTransport{closedCh: make(chan struct{})} }
func (t *stuckTransport) Write(p []byte) (int, error) {
	if t.closed.Load() {
		return 0, errors.New("closed")
	}
	return len(p), nil
}
func (t *stuckTransport) Read(p []byte) (int, error) {
	<-t.closedCh
	return 0, errors.New("closed")
}
func (t *stuckTransport) Close() error {
	t.closed.Store(true)
	t.once.Do(func() { close(t.closedCh) })
	return nil
}

type resultSink struct {
	mu   sync.Mutex
	got  []*core.IPCResponse
	stat []bool
}

func (s *resultSink) fn(resp *core.IPCResponse, isStatus bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.got = append(s.got, resp)
	s.stat = append(s.stat, isStatus)
}

func (s *resultSink) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.got)
}

// 核心回归：传输层永远不回话时，CallAsync 调用方（模拟 UI 线程）
// 必须立即返回，绝不被阻塞——旧实现在这里会卡住数秒到永久。
func TestCallAsyncNeverBlocksOnStuckTransport(t *testing.T) {
	stuck := newStuckTransport()
	c := New(func() (Transport, error) { return stuck, nil }, nil)
	start := time.Now()
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, 300*time.Millisecond) {
		t.Fatal("首个请求应抢到单飞位")
	}
	if el := time.Since(start); el > 100*time.Millisecond {
		t.Fatalf("CallAsync 阻塞了调用方 %v——UI 线程会被同样堵住", el)
	}
	// 超时后单飞位必须释放、连接必须被关（打断阻塞读）。
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if !c.inflight.Load() {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if c.inflight.Load() {
		t.Fatal("超时后单飞位未释放")
	}
	if !stuck.closed.Load() {
		t.Fatal("超时后未关连接打断阻塞读")
	}
}

// 超时复位后下一次请求重新拨号并能成功。
func TestTimeoutThenRedialSucceeds(t *testing.T) {
	var dials atomic.Int32
	sink := &resultSink{}
	c := New(func() (Transport, error) {
		if dials.Add(1) == 1 {
			return newStuckTransport(), nil
		}
		return &echoTransport{}, nil
	}, sink.fn)
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, 200*time.Millisecond) {
		t.Fatal("首个请求应被接受")
	}
	// 等首个请求超时复位
	deadline := time.Now().Add(2 * time.Second)
	for c.inflight.Load() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, 2*time.Second) {
		t.Fatal("复位后请求应被接受")
	}
	deadline = time.Now().Add(2 * time.Second)
	for sink.count() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if sink.count() != 1 {
		t.Fatalf("应收到 1 条应答，实际 %d", sink.count())
	}
	if dials.Load() != 2 {
		t.Fatalf("应拨号 2 次（超时后重拨），实际 %d", dials.Load())
	}
}

// 单飞语义：在途时新请求被丢弃（返回 false），不排队、不阻塞。
func TestSingleFlightDropsWhileBusy(t *testing.T) {
	sink := &resultSink{}
	c := New(func() (Transport, error) { return &echoTransport{delay: 300 * time.Millisecond}, nil }, sink.fn)
	if !c.CallAsync(core.IPCRequest{T: "unlock"}, false, 3*time.Second) {
		t.Fatal("首个请求应被接受")
	}
	start := time.Now()
	if c.CallAsync(core.IPCRequest{T: "status"}, true, 3*time.Second) {
		t.Fatal("在途时第二个请求应被丢弃")
	}
	if el := time.Since(start); el > 100*time.Millisecond {
		t.Fatalf("丢弃判定阻塞了调用方 %v", el)
	}
	deadline := time.Now().Add(2 * time.Second)
	for sink.count() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if sink.count() != 1 {
		t.Fatalf("应只完成 1 条请求，回调 %d 次", sink.count())
	}
}

// 成功路径：应答原样送达回调，isStatus 标记正确透传。
func TestSuccessDeliversResponse(t *testing.T) {
	sink := &resultSink{}
	c := New(func() (Transport, error) { return &echoTransport{}, nil }, sink.fn)
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, 2*time.Second) {
		t.Fatal("请求应被接受")
	}
	deadline := time.Now().Add(2 * time.Second)
	for sink.count() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if sink.count() != 1 {
		t.Fatal("未收到应答回调")
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	if sink.got[0].State != "Locked" || sink.got[0].Code != core.CodeOK {
		t.Fatalf("应答内容不对：%+v", sink.got[0])
	}
	if !sink.stat[0] {
		t.Fatal("isStatus 应为 true")
	}
}

// 拨号失败：不回调、不占位，可立即重试。
func TestDialErrorReleasesFlight(t *testing.T) {
	var dials atomic.Int32
	c := New(func() (Transport, error) {
		dials.Add(1)
		return nil, errors.New("pipe down")
	}, (&resultSink{}).fn)
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, time.Second) {
		t.Fatal("请求应被接受")
	}
	deadline := time.Now().Add(2 * time.Second)
	for c.inflight.Load() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if c.inflight.Load() {
		t.Fatal("拨号失败后单飞位未释放")
	}
	if !c.CallAsync(core.IPCRequest{T: "status"}, true, time.Second) {
		t.Fatal("拨号失败后应可立即重试")
	}
}

// Do（hello 用）：卡死的传输同样必须按超时返回错误而不是永挂。
func TestDoTimesOutOnStuckTransport(t *testing.T) {
	stuck := newStuckTransport()
	c := New(func() (Transport, error) { return stuck, nil }, nil)
	start := time.Now()
	_, err := c.Do(core.IPCRequest{T: "hello"}, 250*time.Millisecond)
	if err == nil {
		t.Fatal("卡死传输应超时报错")
	}
	if el := time.Since(start); el > 2*time.Second {
		t.Fatalf("Do 超时不干脆：%v", el)
	}
	if !stuck.closed.Load() {
		t.Fatal("超时应关连接")
	}
}

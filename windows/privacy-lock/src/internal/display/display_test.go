package display

import (
	"testing"
	"time"
)

var t0 = time.Date(2026, 10, 24, 21, 30, 0, 0, time.UTC)

// 规格四段迁移之一：上锁后默认就是暗屏，控件不可见。
func TestStartsDark(t *testing.T) {
	f := New(DefaultIdleAfter)
	if f.State() != StateDark {
		t.Fatalf("初始状态 = %v, want StateDark", f.State())
	}
	if f.ControlsVisible() {
		t.Fatal("暗屏态不应露出控件")
	}
}

// 规格四段迁移之二：物理输入唤醒，露出密码框。
func TestPhysicalInputWakes(t *testing.T) {
	f := New(DefaultIdleAfter)
	if !f.OnPhysicalInput(t0) {
		t.Fatal("物理输入应触发 Dark→Awake 迁移")
	}
	if f.State() != StateAwake || !f.ControlsVisible() {
		t.Fatalf("唤醒后状态 = %v, want StateAwake 且控件可见", f.State())
	}
	// 唤醒态再来物理输入不算迁移，但要刷新计时（由 TestPhysicalInputExtendsWake 验）。
	if f.OnPhysicalInput(t0.Add(time.Second)) {
		t.Fatal("已唤醒时物理输入不应报告迁移")
	}
}

// 规格四段迁移之三：唤醒后满 60 秒无物理输入 → 再次暗屏（59 秒还亮着）。
func TestIdleSixtySecondsRedarkens(t *testing.T) {
	f := New(DefaultIdleAfter)
	f.OnPhysicalInput(t0)
	if f.Tick(t0.Add(59 * time.Second)) {
		t.Fatal("59 秒不应再暗屏")
	}
	if f.State() != StateAwake {
		t.Fatal("59 秒时应仍为唤醒态")
	}
	if !f.Tick(t0.Add(60 * time.Second)) {
		t.Fatal("60 秒无输入应触发 Awake→Dark 迁移")
	}
	if f.State() != StateDark || f.ControlsVisible() {
		t.Fatal("再暗屏后应为全黑、控件收起")
	}
}

// 规格四段迁移之四：解锁成功 → 显示恢复正常（Gone），之后输入不再改变状态。
func TestUnlockRestoresNormal(t *testing.T) {
	for _, startAwake := range []bool{true, false} {
		f := New(DefaultIdleAfter)
		if startAwake {
			f.OnPhysicalInput(t0)
		}
		if !f.OnUnlocked() {
			t.Fatalf("startAwake=%v：解锁应迁移到 Gone", startAwake)
		}
		if f.State() != StateGone {
			t.Fatalf("startAwake=%v：解锁后状态 = %v, want StateGone", startAwake, f.State())
		}
		if f.OnPhysicalInput(t0.Add(time.Minute)) || f.Tick(t0.Add(2*time.Minute)) {
			t.Fatal("Gone 态不应再被输入/计时改变")
		}
		if f.OnUnlocked() {
			t.Fatal("重复解锁不应报告迁移")
		}
	}
}

// 循环：暗屏→唤醒→再暗屏→再唤醒，反复成立。
func TestWakeDarkWakeCycle(t *testing.T) {
	f := New(DefaultIdleAfter)
	now := t0
	for i := 0; i < 3; i++ {
		if !f.OnPhysicalInput(now) {
			t.Fatalf("第 %d 轮：物理输入应唤醒", i)
		}
		now = now.Add(60 * time.Second)
		if !f.Tick(now) {
			t.Fatalf("第 %d 轮：60 秒空闲应再暗屏", i)
		}
		now = now.Add(time.Second)
	}
}

// 单列项（站长亲定）：注入输入（模拟远程 SendInput）绝不唤醒——
// 暗屏时来多少次、隔多久来，屏幕都不亮、密码框不弹。
func TestInjectedInputNeverWakes(t *testing.T) {
	f := New(DefaultIdleAfter)
	for i := 0; i < 100; i++ {
		now := t0.Add(time.Duration(i) * 30 * time.Second)
		if f.OnInjectedInput(now) {
			t.Fatal("注入输入不应触发任何迁移")
		}
		if f.Tick(now) {
			t.Fatal("暗屏态 Tick 不应迁移")
		}
		if f.State() != StateDark || f.ControlsVisible() {
			t.Fatalf("第 %d 次注入后状态 = %v，屏幕被远程输入点亮了", i, f.State())
		}
	}
}

// 单列项（续）：注入输入也不许延长唤醒窗口——本地人唤醒后走到一边，
// 远程再活跃，满 60 秒（按最后一次物理输入计）照样再暗屏。
func TestInjectedInputDoesNotExtendWake(t *testing.T) {
	f := New(DefaultIdleAfter)
	f.OnPhysicalInput(t0) // 本地人唤醒
	// 远程在第 50 秒注入一串输入
	for s := 50; s < 60; s++ {
		f.OnInjectedInput(t0.Add(time.Duration(s) * time.Second))
	}
	if f.Tick(t0.Add(59 * time.Second)) {
		t.Fatal("59 秒不应暗屏")
	}
	if !f.Tick(t0.Add(60 * time.Second)) {
		t.Fatal("注入输入不许续命：60 秒（自最后物理输入）应再暗屏")
	}
}

// 对照：物理输入会延长唤醒窗口（本地人一直在用就不许黑掉）。
func TestPhysicalInputExtendsWake(t *testing.T) {
	f := New(DefaultIdleAfter)
	f.OnPhysicalInput(t0)
	f.OnPhysicalInput(t0.Add(50 * time.Second)) // 本地人在第 50 秒又动了
	if f.Tick(t0.Add(109 * time.Second)) {
		t.Fatal("距最后物理输入 59 秒，不应暗屏")
	}
	if !f.Tick(t0.Add(110 * time.Second)) {
		t.Fatal("距最后物理输入 60 秒，应再暗屏")
	}
}

// 完整叙事：上锁（暗屏）→ 本地人动键鼠（唤醒）→ 停手 60 秒（再暗屏）
// → 再动（再唤醒）→ 输对密码解锁（恢复正常显示）。
func TestFullSequence(t *testing.T) {
	f := New(DefaultIdleAfter)
	if f.State() != StateDark {
		t.Fatal("上锁后应暗屏")
	}
	if !f.OnPhysicalInput(t0) || !f.ControlsVisible() {
		t.Fatal("物理输入应唤醒并露出密码框")
	}
	if !f.Tick(t0.Add(60*time.Second)) || f.ControlsVisible() {
		t.Fatal("60 秒无操作应再暗屏并收起密码框")
	}
	if !f.OnPhysicalInput(t0.Add(61 * time.Second)) {
		t.Fatal("再动键鼠应再唤醒")
	}
	if !f.OnUnlocked() || f.State() != StateGone {
		t.Fatal("解锁成功应恢复正常显示")
	}
}

// 注入标记分类：键盘 0x01 是扩展键位（物理），别误杀；鼠标 0x01 就是注入。
func TestInjectedFlagClassification(t *testing.T) {
	kb := []struct {
		flags uint32
		want  bool
	}{
		{0x00, false}, // 普通物理按键
		{0x01, false}, // LLKHF_EXTENDED：扩展键，仍是物理输入
		{0x80, false}, // LLKHF_UP：松开，仍是物理输入
		{0x10, true},  // LLKHF_INJECTED
		{0x02, true},  // LLKHF_LOWER_IL_INJECTED
		{0x12, true},  // 两位齐
		{0x11, true},  // 扩展+注入：注入优先判合成
	}
	for _, c := range kb {
		if got := KeyboardInjected(c.flags); got != c.want {
			t.Errorf("KeyboardInjected(%#x) = %v, want %v", c.flags, got, c.want)
		}
	}
	ms := []struct {
		flags uint32
		want  bool
	}{
		{0x00, false}, // 普通物理鼠标
		{0x01, true},  // LLMHF_INJECTED
		{0x02, true},  // LLMHF_LOWER_IL_INJECTED
		{0x03, true},
	}
	for _, c := range ms {
		if got := MouseInjected(c.flags); got != c.want {
			t.Errorf("MouseInjected(%#x) = %v, want %v", c.flags, got, c.want)
		}
	}
}

// 降级路径：钩子装不上时钉住唤醒——多久都不许再暗屏，解锁仍生效。
func TestPinAwakeFallback(t *testing.T) {
	f := New(DefaultIdleAfter)
	f.PinAwake()
	if !f.ControlsVisible() {
		t.Fatal("钉住后控件应常显")
	}
	if f.Tick(t0.Add(24 * time.Hour)) {
		t.Fatal("钉住后 Tick 不应暗屏")
	}
	if !f.OnUnlocked() || f.State() != StateGone {
		t.Fatal("钉住态下解锁应照常恢复正常")
	}
	f.PinAwake() // Gone 后再钉无效
	if f.State() != StateGone {
		t.Fatal("Gone 后 PinAwake 不应复活显示状态")
	}
}

// 自定义空闲时长也成立（实验室用短时长验同一逻辑）。
func TestCustomIdleDuration(t *testing.T) {
	f := New(5 * time.Second)
	f.OnPhysicalInput(t0)
	if f.Tick(t0.Add(4 * time.Second)) {
		t.Fatal("4 秒不应暗屏")
	}
	if !f.Tick(t0.Add(5 * time.Second)) {
		t.Fatal("5 秒应暗屏")
	}
	if f2 := New(0); f2.idleAfter != DefaultIdleAfter {
		t.Fatal("idleAfter<=0 应回落默认 60 秒")
	}
}

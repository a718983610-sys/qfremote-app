// Package display 是本机锁的「暗屏⇄唤醒」显示子状态机（纯逻辑、平台中立）。
//
// 规格（privacy-lock-plan.md 追加规格，2026-10-24 站长亲定）：只管锁着时
// 本地屏幕怎么亮灭，锁本体规则（手动开关、一次性密码、5 次重启、找回）
// 一概不碰。
//
//   - 上锁后：本地全黑（暗屏），密码框收起；远端画面不受影响（黑窗本身
//     带 WDA_EXCLUDEFROMCAPTURE，见 qflockui）。
//   - 只有「人在实体电脑前的物理键鼠动作」能唤醒，露出密码框。
//   - 唤醒后 60 秒无物理输入 → 再次暗屏，如此循环。
//   - 远程注入的输入（SendInput 等合成输入）、系统通知、程序弹窗都
//     不许亮屏：注入输入既不唤醒、也不延长唤醒窗口。
//
// 为什么不用 GetLastInputInfo 判空闲：它把注入输入也计入「最后输入」，
// 远程一操作本地空闲计时就被清零，与「远程不唤醒」直接冲突。这里用
// 低级钩子 flags 里的注入标记区分物理/合成输入（见 KeyboardInjected /
// MouseInjected），只累计物理输入时刻——这是满足该规格的等效可靠信号。
package display

import "time"

// State 是显示子状态。
type State int

const (
	// StateDark 暗屏：全黑，全部控件收起。
	StateDark State = iota
	// StateAwake 唤醒：露出当前视图（解锁/找回）的控件。
	StateAwake
	// StateGone 已解锁或关锁：显示恢复正常，UI 进程随即退出。
	StateGone
)

// DefaultIdleAfter 是唤醒后无物理输入自动再暗屏的时长（规格：1 分钟）。
const DefaultIdleAfter = 60 * time.Second

// Win32 低级钩子 flags 的注入标记（公开常量）：
//   - KBDLLHOOKSTRUCT.flags：LLKHF_INJECTED = 0x10、LLKHF_LOWER_IL_INJECTED = 0x02
//     （注意 0x01 是 LLKHF_EXTENDED，不是注入，别误判）。
//   - MSLLHOOKSTRUCT.flags：LLMHF_INJECTED = 0x01、LLMHF_LOWER_IL_INJECTED = 0x02。
//
// 低完整性进程注入的输入同样是合成输入，一并算注入：宁可把可疑输入
// 当合成输入（不亮屏），也不让它把屏幕点亮。
const (
	llkhfInjected        = 0x10
	llkhfLowerILInjected = 0x02
	llmhfInjected        = 0x01
	llmhfLowerILInjected = 0x02
)

// KeyboardInjected 判断一条低级键盘钩子事件是否为注入（合成）输入。
func KeyboardInjected(flags uint32) bool {
	return flags&(llkhfInjected|llkhfLowerILInjected) != 0
}

// MouseInjected 判断一条低级鼠标钩子事件是否为注入（合成）输入。
func MouseInjected(flags uint32) bool {
	return flags&(llmhfInjected|llmhfLowerILInjected) != 0
}

// FSM 是显示子状态机。只由 UI 进程主线程访问（钩子回调与窗口过程
// 同线程），不做并发保护。
type FSM struct {
	state        State
	idleAfter    time.Duration
	lastPhysical time.Time
	pinned       bool
}

// New 建一个处于暗屏态的状态机：上锁即暗屏，等第一个物理输入才唤醒。
func New(idleAfter time.Duration) *FSM {
	if idleAfter <= 0 {
		idleAfter = DefaultIdleAfter
	}
	return &FSM{state: StateDark, idleAfter: idleAfter}
}

// State 返回当前显示子状态。
func (f *FSM) State() State { return f.state }

// ControlsVisible 表示当前是否应露出控件（密码框等）。
func (f *FSM) ControlsVisible() bool { return f.state == StateAwake }

// OnPhysicalInput 记一次实体键鼠动作：刷新空闲计时；暗屏时唤醒。
// 返回 true 表示发生了 Dark→Awake 迁移（调用方据此刷新控件可见性）。
func (f *FSM) OnPhysicalInput(now time.Time) bool {
	if f.state == StateGone {
		return false
	}
	f.lastPhysical = now
	if f.state == StateDark {
		f.state = StateAwake
		return true
	}
	return false
}

// OnInjectedInput 记一次注入（合成）输入：按总原则直接忽略——不唤醒、
// 不刷新空闲计时。方法留空是刻意的，调用方照常上报即可。
func (f *FSM) OnInjectedInput(now time.Time) bool { return false }

// PinAwake 把状态机钉在唤醒态（降级路径）：低级钩子装不上、无法可靠
// 区分物理/注入输入时用——宁可回到 2.0.0 的控件常显，也绝不让本地
// 用户被黑屏挡在自己的电脑外。钉住后 Tick 不再暗屏，解锁照常生效。
func (f *FSM) PinAwake() {
	if f.state == StateGone {
		return
	}
	f.state = StateAwake
	f.pinned = true
}

// Tick 推进一步空闲判定：唤醒态下距最后一次物理输入达到 idleAfter
// 则回到暗屏。返回 true 表示发生了 Awake→Dark 迁移。
func (f *FSM) Tick(now time.Time) bool {
	if f.pinned || f.state != StateAwake {
		return false
	}
	if now.Sub(f.lastPhysical) >= f.idleAfter {
		f.state = StateDark
		return true
	}
	return false
}

// OnUnlocked 在本地解锁成功或远程关锁（服务状态变 Off）时调用：
// 进入 Gone 态，显示恢复正常。返回 true 表示发生了迁移。
func (f *FSM) OnUnlocked() bool {
	if f.state == StateGone {
		return false
	}
	f.state = StateGone
	return true
}

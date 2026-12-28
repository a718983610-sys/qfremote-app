//go:build windows

// QFLockUI：QFRemote 本机锁的会话 UI 进程（由服务看门狗按会话拉起）。
// 每台显示器一个全屏黑窗，设 WDA_EXCLUDEFROMCAPTURE 让远端抓不到
// 本窗（远端照常看桌面，本地只见黑屏＋密码框）。控件只建在主屏。
// 本进程不持有任何状态：解锁/找回都经命名管道问服务（core 状态机）。
//
// 显示子状态（2.0.1 起，privacy-lock-plan.md 追加规格，纯本机呈现，
// 不进服务状态机、不进 status.json）：上锁即暗屏（全黑、密码框收起）；
// 只有实体键鼠的物理输入能唤醒露出密码框；唤醒后 60 秒无物理输入
// 再次暗屏，循环往复；解锁/关锁后进程退出、显示恢复正常。物理/合成
// 输入的区分靠低级钩子 flags 的注入标记（internal/display）——远程
// 注入的输入不唤醒、不续命；系统通知/程序弹窗顶不掉常驻置顶黑窗，
// 同样亮不了屏。钩子只观察、绝不拦截或改写任何输入（永远放行给
// CallNextHookEx），与 WORKORDER「不注册钩子封杀组合键」的红线不冲突。
//
// 「未响应」根治（2.0.2）：2.0.1 及以前在上锁瞬间可复现 Windows
// 挂起对话框（站长 2026-10-25 真机亲撞），三条根因都在本文件旧版：
//  1. 主 goroutine 没有 LockOSThread：窗口、钩子、消息队列都是线程
//     亲和的，Go 调度器却可自由迁移 goroutine，GetMessage 可能跑到
//     没有这些窗口的线程上，消息无人泵。
//  2. 全部初始化（逐屏建窗＋逐窗捕获排除＋17 个控件＋双钩子）串行
//     压在消息循环启动之前，而黑窗建窗即 WS_VISIBLE——窗口已经
//     露面、消息却没人处理，任何一步慢几秒就是「未响应」。
//  3. asyncRequest 在 UI 线程抢 pipeMu，工作协程却持同一把锁做
//     最长 3 秒拨号＋无期限阻塞读：状态轮询撞上在途请求（hello
//     拨号/Argon2 校验/服务器验密）时，窗口过程直接被 mutex 堵死。
// 修法：init() 里 LockOSThread 钉死 UI 线程；建窗先不显示，进消息
// 循环后用 WM_APP_INIT 分步初始化（每步一块屏的捕获排除，步间照常
// 泵消息），全部就绪才 ShowWindow——慢初始化期间没有任何可见窗口，
// 挂起对话框无从谈起；管道层换 internal/ipcclient（UI 线程只做原子
// 单飞抢占，I/O 全在工作协程且带硬超时，超时关连接复位）。
package main

import (
	"fmt"
	"os"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"qfremote/qflock/internal/core"
	"qfremote/qflock/internal/display"
	"qfremote/qflock/internal/ipcclient"
	"qfremote/qflock/internal/pipewin"
)

// Win32 的窗口、钩子与消息队列都绑定创建它们的 OS 线程；
// 主 goroutine 必须全程钉在同一线程上（见文件头根治说明 1）。
func init() { runtime.LockOSThread() }

// —— 文案表（WORKORDER §10，待文案线定稿；改文案只改这里） ——
var S = struct {
	Title, Prompt, UnlockBtn, ForgotBtn, WrongPwFmt, WaitFmt, RebootMsg,
	RecoverTitle, LblAccount, LblLoginPw, LblNewPw, LblNewPw2,
	RecoverSubmit, BackBtn, RecoverBadCred, NotOwner, Unreachable,
	RecoverOK, FaultMsg, PwMismatch, PwEmpty, NetWait string
}{
	Title:          "此电脑已锁定",
	Prompt:         "请输入本次锁屏密码。",
	UnlockBtn:      "解锁",
	ForgotBtn:      "忘记本次密码",
	WrongPwFmt:     "密码不对，请检查后重试。（还可再试 %d 次）",
	WaitFmt:        "输错次数较多，请等待 %d 秒后重试。",
	RebootMsg:      "错误次数已达上限，系统将重启。",
	RecoverTitle:   "用登录密码重设本次密码",
	LblAccount:     "QFRemote 账号",
	LblLoginPw:     "登录密码",
	LblNewPw:       "新的锁屏密码",
	LblNewPw2:      "再输一次新密码",
	RecoverSubmit:  "重设密码",
	BackBtn:        "返回",
	RecoverBadCred: "账号或登录密码不对，请检查后重试。",
	NotOwner:       "这个账号不是本机机主账号，不能重设。",
	Unreachable:    "连不上服务器，请检查网络后重试。",
	RecoverOK:      "已重设，请输入新密码解锁。",
	FaultMsg:       "锁定组件状态异常，请联系管理员处理。",
	PwMismatch:     "两次输入的新密码不一致，请检查后重试。",
	PwEmpty:        "密码不能为空，请检查后重试。",
	NetWait:        "正在验证，请稍候。",
}

// —— Win32 基础 ——
var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")

	pRegisterClassEx     = user32.NewProc("RegisterClassExW")
	pCreateWindowEx      = user32.NewProc("CreateWindowExW")
	pDefWindowProc       = user32.NewProc("DefWindowProcW")
	pGetMessage          = user32.NewProc("GetMessageW")
	pTranslateMessage    = user32.NewProc("TranslateMessage")
	pDispatchMessage     = user32.NewProc("DispatchMessageW")
	pPostQuitMessage     = user32.NewProc("PostQuitMessage")
	pDestroyWindow       = user32.NewProc("DestroyWindow")
	pShowWindow          = user32.NewProc("ShowWindow")
	pSetWindowText       = user32.NewProc("SetWindowTextW")
	pGetWindowText       = user32.NewProc("GetWindowTextW")
	pGetWindowTextLength = user32.NewProc("GetWindowTextLengthW")
	pSendMessage         = user32.NewProc("SendMessageW")
	pSetWindowPos        = user32.NewProc("SetWindowPos")
	pSetForegroundWindow = user32.NewProc("SetForegroundWindow")
	pSetFocus            = user32.NewProc("SetFocus")
	pSetTimer            = user32.NewProc("SetTimer")
	pEnumDisplayMonitors = user32.NewProc("EnumDisplayMonitors")
	pSetWindowAffinity   = user32.NewProc("SetWindowDisplayAffinity")
	pGetWindowAffinity   = user32.NewProc("GetWindowDisplayAffinity")
	pSetWindowLongPtr    = user32.NewProc("SetWindowLongPtrW")
	pCallWindowProc      = user32.NewProc("CallWindowProcW")
	pPostMessage         = user32.NewProc("PostMessageW")
	pGetStockObject      = gdi32.NewProc("GetStockObject")
	pProcessIdToSession  = kernel32.NewProc("ProcessIdToSessionId")
	pSetWindowsHookEx    = user32.NewProc("SetWindowsHookExW")
	pCallNextHookEx      = user32.NewProc("CallNextHookEx")
	pGetModuleHandle     = kernel32.NewProc("GetModuleHandleW")
)

const (
	wsPopup               = 0x80000000
	wsChild               = 0x40000000
	wsVisible             = 0x10000000
	wsExTopmost           = 0x00000008
	wsExToolWindow        = 0x00000080
	swShow                = 5
	swHide                = 0
	wmDestroy             = 0x0002
	wmCommand             = 0x0111
	wmTimer               = 0x0113
	wmKeyDown             = 0x0100
	wmDisplayChange       = 0x007E
	wmApp                 = 0x8000
	wmAppResult           = wmApp + 1
	wmAppStatus           = wmApp + 2
	wmAppRebuild          = wmApp + 3
	wmAppDisplay          = wmApp + 4 // 物理输入唤醒，刷新控件可见性
	wmAppInit             = wmApp + 5 // 分步初始化：每条消息推进一小步
	whKeyboardLL          = 13
	whMouseLL             = 14
	hcAction              = 0
	wmSetFont             = 0x0030
	esPassword            = 0x0020
	ssCenter              = 0x0001
	hwndTopmost           = ^uintptr(0) // (HWND)-1
	swpNoSize             = 0x0001
	swpNoMove             = 0x0002
	swpNoActivate         = 0x0010
	gwlpWndProc           = ^uintptr(3) // -4
	vkReturn              = 0x0D
	wdaExcludeFromCapture = 0x00000011
	defaultGuiFont        = 17
	idUnlockBtn           = 1001
	idForgotBtn           = 1002
	idRecoverBtn          = 1003
	idBackBtn             = 1004
	timerPoll             = 1
	timerTick             = 2
)

type rect struct{ Left, Top, Right, Bottom int32 }

type wndClassEx struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   windows.Handle
	Icon       windows.Handle
	Cursor     windows.Handle
	Background windows.Handle
	MenuName   *uint16
	ClassName  *uint16
	IconSm     windows.Handle
}

type msg struct {
	Hwnd    windows.Handle
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      struct{ X, Y int32 }
}

var (
	className, _ = windows.UTF16PtrFromString("QFLockUIClass")
	monitors     []rect
	windowsH     []windows.Handle
	mainHwnd     windows.Handle
	hFont        uintptr

	// 主屏控件
	ctlTitle, ctlPrompt, ctlEditPw, ctlHint, ctlBtnUnlock, ctlBtnForgot windows.Handle
	ctlRecTitle, ctlLblAcc, ctlEditAcc, ctlLblLogin, ctlEditLogin       windows.Handle
	ctlLblNew, ctlEditNew, ctlLblNew2, ctlEditNew2, ctlRecHint          windows.Handle
	ctlBtnRecover, ctlBtnBack                                           windows.Handle

	inRecover   bool
	waitUntil   time.Time
	affinityVal = "unknown"

	// 显示子状态机（暗屏⇄唤醒）与低级钩子句柄；只在主线程访问。
	dispFSM = display.New(display.DefaultIdleAfter)
	hookKB  windows.Handle
	hookMS  windows.Handle

	// 分步初始化状态（只在主线程访问）：黑窗先隐藏建成，WM_APP_INIT
	// 逐步做捕获排除（每步一块屏）→装钩子→最后才显示并启动定时器。
	initAffinityIdx  int
	initAllAffinity  = true
	hooksInstalled   bool
	initDone         bool
	windowsShown     bool
	helloLaunched    bool

	// 管道客户端：UI 线程只经 CallAsync 原子抢占，永不碰 I/O 与锁。
	lockClient *ipcclient.Client

	pendingMu     sync.Mutex
	pendingResult *core.IPCResponse
	pendingStatus *core.IPCResponse
)

func utf16(s string) *uint16 {
	p, _ := windows.UTF16PtrFromString(s)
	return p
}

func createControl(class, text string, style uintptr, x, y, wd, ht int32, parent windows.Handle, id uintptr) windows.Handle {
	// 不带 WS_VISIBLE：控件可见性一律由 applyVisibility 在初始化
	// 完成后统一决定（暗屏态全收、唤醒态按视图露），建窗期不露脸。
	raw, _, _ := pCreateWindowEx.Call(0,
		uintptr(unsafe.Pointer(utf16(class))),
		uintptr(unsafe.Pointer(utf16(text))),
		wsChild|style,
		uintptr(x), uintptr(y), uintptr(wd), uintptr(ht),
		uintptr(parent), id, 0, 0)
	h := windows.Handle(raw)
	if hFont != 0 {
		pSendMessage.Call(uintptr(h), wmSetFont, hFont, 1)
	}
	return h
}

func setText(h windows.Handle, s string) {
	if h != 0 {
		pSetWindowText.Call(uintptr(h), uintptr(unsafe.Pointer(utf16(s))))
	}
}

func getText(h windows.Handle) string {
	n, _, _ := pGetWindowTextLength.Call(uintptr(h))
	if n == 0 {
		return ""
	}
	buf := make([]uint16, n+2)
	pGetWindowText.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	return windows.UTF16ToString(buf)
}

func showCtl(h windows.Handle, show bool) {
	if h == 0 {
		return
	}
	if show {
		pShowWindow.Call(uintptr(h), swShow)
	} else {
		pShowWindow.Call(uintptr(h), swHide)
	}
}

// —— 显示子状态：控件可见性漏斗 ——
// 视图（解锁/找回）决定「哪些控件该出现」，显示子状态决定「现在许不许
// 出现」：暗屏时一律收起（全黑），唤醒时才按当前视图露出。
func unlockCtls() []windows.Handle {
	return []windows.Handle{ctlTitle, ctlPrompt, ctlEditPw, ctlHint, ctlBtnUnlock, ctlBtnForgot}
}

func recoverCtls() []windows.Handle {
	return []windows.Handle{ctlRecTitle, ctlLblAcc, ctlEditAcc, ctlLblLogin, ctlEditLogin,
		ctlLblNew, ctlEditNew, ctlLblNew2, ctlEditNew2, ctlRecHint, ctlBtnRecover, ctlBtnBack}
}

func applyVisibility() {
	awake := dispFSM.ControlsVisible()
	for _, h := range unlockCtls() {
		showCtl(h, awake && !inRecover)
	}
	for _, h := range recoverCtls() {
		showCtl(h, awake && inRecover)
	}
	if awake {
		if inRecover && ctlEditAcc != 0 {
			pSetFocus.Call(uintptr(ctlEditAcc))
		}
		if !inRecover && ctlEditPw != 0 {
			pSetFocus.Call(uintptr(ctlEditPw))
		}
	}
}

// darken 收起密码框时把已输入的密码与提示一并清掉，不留半截密码在黑屏下。
func darken() {
	setText(ctlEditPw, "")
	setText(ctlEditLogin, "")
	setText(ctlEditNew, "")
	setText(ctlEditNew2, "")
	setText(ctlHint, "")
	setText(ctlRecHint, "")
	applyVisibility()
}

// —— 低级钩子：只观察物理/注入，不拦截、不改写任何输入 ——
// 钩子回调跑在主线程（与窗口过程同线程），dispFSM 无需加锁。
type kbdLLHookStruct struct {
	VkCode, ScanCode, Flags, Time uint32
	DwExtraInfo                   uintptr
}

type msLLHookStruct struct {
	PtX, PtY               int32
	MouseData, Flags, Time uint32
	DwExtraInfo            uintptr
}

func notePhysicalInput() {
	// 只在 Dark→Awake 迁移时才投递消息刷新可见性，避免高频鼠标移动刷屏。
	if dispFSM.OnPhysicalInput(time.Now()) && mainHwnd != 0 {
		pPostMessage.Call(uintptr(mainHwnd), wmAppDisplay, 0, 0)
	}
}

var kbHookCb = syscall.NewCallback(func(nCode int32, wParam, lParam uintptr) uintptr {
	if nCode == hcAction && lParam != 0 {
		hs := (*kbdLLHookStruct)(unsafe.Pointer(lParam))
		if display.KeyboardInjected(hs.Flags) {
			dispFSM.OnInjectedInput(time.Now())
		} else {
			notePhysicalInput()
		}
	}
	r, _, _ := pCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
	return r
})

var msHookCb = syscall.NewCallback(func(nCode int32, wParam, lParam uintptr) uintptr {
	if nCode == hcAction && lParam != 0 {
		hs := (*msLLHookStruct)(unsafe.Pointer(lParam))
		if display.MouseInjected(hs.Flags) {
			dispFSM.OnInjectedInput(time.Now())
		} else {
			notePhysicalInput()
		}
	}
	r, _, _ := pCallNextHookEx.Call(0, uintptr(nCode), wParam, lParam)
	return r
})

func installHooks() {
	hooksInstalled = true // 钩子是线程级的：显示重建（WM_DISPLAYCHANGE）不重装
	hmod, _, _ := pGetModuleHandle.Call(0)
	if h, _, _ := pSetWindowsHookEx.Call(whKeyboardLL, kbHookCb, hmod, 0); h != 0 {
		hookKB = windows.Handle(h)
	}
	if h, _, _ := pSetWindowsHookEx.Call(whMouseLL, msHookCb, hmod, 0); h != 0 {
		hookMS = windows.Handle(h)
	}
	if hookKB == 0 || hookMS == 0 {
		// 钩子不全：无法可靠区分物理/注入输入，降级为控件常显
		// （2.0.0 行为），绝不让用户被黑屏挡在自己电脑外。
		dispFSM.PinAwake()
		applyVisibility()
	}
}

var monitorEnumCb = syscall.NewCallback(func(hMonitor, hdc uintptr, r *rect, data uintptr) uintptr {
	if r != nil {
		monitors = append(monitors, *r)
	}
	return 1
})

func affinityOKFor(hwnd windows.Handle) bool {
	r, _, _ := pSetWindowAffinity.Call(uintptr(hwnd), wdaExcludeFromCapture)
	if r == 0 {
		return false
	}
	var cur uint32
	r2, _, _ := pGetWindowAffinity.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&cur)))
	return r2 != 0 && cur == wdaExcludeFromCapture
}

// buildWindows 只建窗（隐藏）：捕获排除、装钩子、显示全部留给消息
// 循环里的分步初始化（runInitStep）。窗口未显示前，捕获排除尚未
// 生效也不构成泄露——远端抓到的是普通桌面，黑窗根本还不存在于画面上；
// 显示发生在捕获排除全部尝试完毕之后（与 2.0.1 的时序语义一致：
// 2.0.1 也是建窗→设 affinity 的顺序，只是当时挤在循环开始前）。
func buildWindows() {
	monitors = monitors[:0]
	pEnumDisplayMonitors.Call(0, 0, monitorEnumCb, 0)
	if len(monitors) == 0 {
		monitors = []rect{{0, 0, 1920, 1080}}
	}
	for _, m := range monitors {
		mw, mh := m.Right-m.Left, m.Bottom-m.Top
		raw, _, _ := pCreateWindowEx.Call(wsExTopmost|wsExToolWindow,
			uintptr(unsafe.Pointer(className)), 0, wsPopup,
			uintptr(m.Left), uintptr(m.Top), uintptr(mw), uintptr(mh), 0, 0, 0, 0)
		h := windows.Handle(raw)
		if h == 0 {
			continue
		}
		windowsH = append(windowsH, h)
		if m.Left <= 0 && m.Top <= 0 && mainHwnd == 0 {
			mainHwnd = h
			buildControls(h, mw, mh)
		}
	}
}

// runInitStep 是 WM_APP_INIT 的分步初始化：每次调用只推进一小步，
// 步与步之间消息循环照常运转。每块屏的捕获排除单独一步——就算某
// 一步在个别系统上慢，慢的也只是「隐藏窗口的初始化」，没有可见
// 窗口在等消息，Windows 不会（也无从）弹「未响应」。
func runInitStep() {
	// 步 1..N：逐窗捕获排除。
	if initAffinityIdx < len(windowsH) {
		if !affinityOKFor(windowsH[initAffinityIdx]) {
			initAllAffinity = false
		}
		initAffinityIdx++
		pPostMessage.Call(uintptr(mainHwnd), wmAppInit, 0, 0)
		return
	}
	// 步 N+1：装钩子（重建时跳过，钩子是线程级的、还活着）。
	if !hooksInstalled {
		installHooks()
		pPostMessage.Call(uintptr(mainHwnd), wmAppInit, 0, 0)
		return
	}
	// 终步：定稿捕获排除结论 → 显示黑窗 → 亮出前景 → hello → 定时器。
	if initAllAffinity && len(windowsH) > 0 {
		affinityVal = "active"
	} else {
		affinityVal = "failed-degraded"
	}
	for _, h := range windowsH {
		pShowWindow.Call(uintptr(h), swShow)
	}
	windowsShown = true
	applyVisibility()
	if mainHwnd != 0 {
		pSetForegroundWindow.Call(uintptr(mainHwnd))
		if ctlEditPw != 0 && dispFSM.ControlsVisible() {
			pSetFocus.Call(uintptr(ctlEditPw))
		}
	}
	if !helloLaunched {
		helloLaunched = true
		go helloLoop()
	}
	if mainHwnd != 0 && !initDone {
		pSetTimer.Call(uintptr(mainHwnd), timerPoll, 1500, 0)
		pSetTimer.Call(uintptr(mainHwnd), timerTick, 500, 0)
	}
	initDone = true
}

func buildControls(parent windows.Handle, monW, monH int32) {
	px := (monW - 360) / 2
	py := monH/2 - 190
	// 解锁视图
	ctlTitle = createControl("STATIC", S.Title, ssCenter, px, py, 360, 26, parent, 0)
	ctlPrompt = createControl("STATIC", S.Prompt, ssCenter, px, py+34, 360, 22, parent, 0)
	ctlEditPw = createControl("EDIT", "", esPassword, px+30, py+64, 300, 28, parent, 0)
	ctlHint = createControl("STATIC", "", ssCenter, px, py+100, 360, 22, parent, 0)
	ctlBtnUnlock = createControl("BUTTON", S.UnlockBtn, 0, px+100, py+130, 160, 34, parent, idUnlockBtn)
	ctlBtnForgot = createControl("BUTTON", S.ForgotBtn, 0, px+100, py+172, 160, 28, parent, idForgotBtn)
	// 找回视图
	ry := monH/2 - 210
	ctlRecTitle = createControl("STATIC", S.RecoverTitle, ssCenter, px, ry, 360, 26, parent, 0)
	ctlLblAcc = createControl("STATIC", S.LblAccount, 0, px+30, ry+40, 300, 20, parent, 0)
	ctlEditAcc = createControl("EDIT", "", 0, px+30, ry+62, 300, 26, parent, 0)
	ctlLblLogin = createControl("STATIC", S.LblLoginPw, 0, px+30, ry+96, 300, 20, parent, 0)
	ctlEditLogin = createControl("EDIT", "", esPassword, px+30, ry+118, 300, 26, parent, 0)
	ctlLblNew = createControl("STATIC", S.LblNewPw, 0, px+30, ry+152, 300, 20, parent, 0)
	ctlEditNew = createControl("EDIT", "", esPassword, px+30, ry+174, 300, 26, parent, 0)
	ctlLblNew2 = createControl("STATIC", S.LblNewPw2, 0, px+30, ry+208, 300, 20, parent, 0)
	ctlEditNew2 = createControl("EDIT", "", esPassword, px+30, ry+230, 300, 26, parent, 0)
	ctlRecHint = createControl("STATIC", "", ssCenter, px, ry+264, 360, 22, parent, 0)
	ctlBtnRecover = createControl("BUTTON", S.RecoverSubmit, 0, px+30, ry+292, 145, 32, parent, idRecoverBtn)
	ctlBtnBack = createControl("BUTTON", S.BackBtn, 0, px+185, ry+292, 145, 32, parent, idBackBtn)
	setRecoverVisible(false)
	subclassEnter(ctlEditPw, idUnlockBtn)
	subclassEnter(ctlEditLogin, idRecoverBtn)
	subclassEnter(ctlEditNew, idRecoverBtn)
	subclassEnter(ctlEditNew2, idRecoverBtn)
}

func setRecoverVisible(rec bool) {
	inRecover = rec
	applyVisibility()
}

// —— 编辑框 Enter 转按钮命令 ——
var editProcs sync.Map // hwnd -> 原 wndproc

var editSubclassCb = syscall.NewCallback(func(hwnd windows.Handle, message uint32, wParam, lParam uintptr) uintptr {
	if message == wmKeyDown && wParam == vkReturn {
		var btn uintptr
		switch hwnd {
		case ctlEditPw:
			btn = idUnlockBtn
		default:
			btn = idRecoverBtn
		}
		pPostMessage.Call(uintptr(mainHwnd), wmCommand, btn, 0)
		return 0
	}
	old, _ := editProcs.Load(hwnd)
	if old != nil {
		r, _, _ := pCallWindowProc.Call(old.(uintptr), uintptr(hwnd), uintptr(message), wParam, lParam)
		return r
	}
	r, _, _ := pDefWindowProc.Call(uintptr(hwnd), uintptr(message), wParam, lParam)
	return r
})

func subclassEnter(edit windows.Handle, _ uintptr) {
	if edit == 0 {
		return
	}
	old, _, _ := pSetWindowLongPtr.Call(uintptr(edit), gwlpWndProc, editSubclassCb)
	editProcs.Store(edit, old)
}

// —— 管道客户端（internal/ipcclient）——
// UI 线程只调 asyncRequest：内部是一次原子单飞抢占，抢不到就丢弃，
// 永不等待锁或 I/O（这是 2.0.2 根治「未响应」的核心纪律，见文件头）。
// 结果在工作协程里经回调暂存 pending 槽，再投 WM_APP 回主线程处理；
// pendingMu 只保护指针交换，持有时间以纳秒计，且只在工作协程与
// 主线程之间短暂交汇，不跨任何 I/O。
func dialLockPipe() (ipcclient.Transport, error) {
	return pipewin.DialTimeout(`\\.\pipe\QFLockSvc`, 3*time.Second)
}

func onIPCResult(resp *core.IPCResponse, isStatus bool) {
	pendingMu.Lock()
	if isStatus {
		pendingStatus = resp
	} else {
		pendingResult = resp
	}
	pendingMu.Unlock()
	if mainHwnd != 0 {
		if isStatus {
			pPostMessage.Call(uintptr(mainHwnd), wmAppStatus, 0, 0)
		} else {
			pPostMessage.Call(uintptr(mainHwnd), wmAppResult, 0, 0)
		}
	}
}

// requestTimeout 按请求类型给硬超时：状态/解锁只等本机服务
// （Argon2 校验约 0.3~0.7 秒，留足余量）；找回要等服务器验密
// （httpsverify 单次最长约 12 秒），给 30 秒。
func requestTimeout(req core.IPCRequest) time.Duration {
	if req.T == "recover" {
		return 30 * time.Second
	}
	return 10 * time.Second
}

func asyncRequest(req core.IPCRequest, isStatus bool) {
	if lockClient != nil {
		lockClient.CallAsync(req, isStatus, requestTimeout(req))
	}
}

// helloLoop 在工作协程里登记本会话 UI 并回报捕获排除结果
// （服务据此计「真在运行」）；服务刚拉起 UI 时管道可能还没就绪，
// 有限重试。走 ipcclient.Do（带超时、自动复位），不碰 UI 线程。
func helloLoop() {
	for i := 0; i < 20; i++ {
		if _, err := lockClient.Do(core.IPCRequest{
			T: "hello", Session: sessionID(), Pid: os.Getpid(), Affinity: affinityVal,
		}, 6*time.Second); err == nil {
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func sessionID() int {
	var sid uint32
	pid := uint32(os.Getpid())
	r, _, _ := pProcessIdToSession.Call(uintptr(pid), uintptr(unsafe.Pointer(&sid)))
	if r == 0 {
		return -1
	}
	return int(sid)
}

func doUnlock() {
	pw := getText(ctlEditPw)
	setText(ctlEditPw, "")
	if pw == "" {
		setText(ctlHint, S.PwEmpty)
		return
	}
	asyncRequest(core.IPCRequest{T: "unlock", Password: pw}, false)
}

func doRecover() {
	acc := getText(ctlEditAcc)
	lpw := getText(ctlEditLogin)
	n1 := getText(ctlEditNew)
	n2 := getText(ctlEditNew2)
	setText(ctlEditLogin, "")
	if n1 == "" {
		setText(ctlRecHint, S.PwEmpty)
		return
	}
	if n1 != n2 {
		setText(ctlRecHint, S.PwMismatch)
		return
	}
	setText(ctlRecHint, S.NetWait)
	asyncRequest(core.IPCRequest{T: "recover", Username: acc, LoginPassword: lpw, NewPassword: n1}, false)
}

func applyResult(r *core.IPCResponse) {
	if r == nil {
		return
	}
	if r.Fault != "" {
		setText(ctlHint, S.FaultMsg)
	}
	if r.Reboot {
		setText(ctlHint, S.RebootMsg)
		return
	}
	if inRecover {
		switch r.Code {
		case core.CodeOK:
			setRecoverVisible(false)
			setText(ctlHint, S.RecoverOK)
		case core.CodeBadCredentials:
			setText(ctlRecHint, S.RecoverBadCred)
		case core.CodeNotOwner:
			setText(ctlRecHint, S.NotOwner)
		case core.CodeServerUnreachable:
			setText(ctlRecHint, S.Unreachable)
		case core.CodeWait:
			waitUntil = time.Now().Add(time.Duration(r.WaitSec) * time.Second)
			setText(ctlRecHint, fmt.Sprintf(S.WaitFmt, r.WaitSec))
		}
		return
	}
	switch r.Code {
	case core.CodeOK:
		// 解锁成功：显示恢复正常，进程退出（状态轮询也会收窗，双保险）
		dispFSM.OnUnlocked()
		pPostQuitMessage.Call(0)
	case core.CodeBadPassword:
		if r.WaitSec > 0 {
			waitUntil = time.Now().Add(time.Duration(r.WaitSec) * time.Second)
			setText(ctlHint, fmt.Sprintf(S.WaitFmt, r.WaitSec))
		} else {
			setText(ctlHint, fmt.Sprintf(S.WrongPwFmt, r.Remaining))
		}
	case core.CodeWait:
		waitUntil = time.Now().Add(time.Duration(r.WaitSec) * time.Second)
		setText(ctlHint, fmt.Sprintf(S.WaitFmt, r.WaitSec))
	case core.CodeNoPasswordSet:
		setText(ctlHint, S.FaultMsg)
	}
	if ctlEditPw != 0 {
		pSetFocus.Call(uintptr(ctlEditPw))
	}
}

func tickTopmost() {
	for _, h := range windowsH {
		pSetWindowPos.Call(uintptr(h), hwndTopmost, 0, 0, 0, 0, swpNoSize|swpNoMove|swpNoActivate)
	}
}

var wndProcCb = syscall.NewCallback(func(hwnd windows.Handle, message uint32, wParam, lParam uintptr) uintptr {
	switch message {
	case wmDestroy:
		pPostQuitMessage.Call(0)
		return 0
	case wmDisplayChange:
		pPostMessage.Call(uintptr(hwnd), wmAppRebuild, 0, 0)
		return 0
	case wmAppInit:
		runInitStep()
		return 0
	case wmAppRebuild:
		for _, h := range windowsH {
			pDestroyWindow.Call(uintptr(h))
		}
		windowsH = nil
		mainHwnd = 0
		// 重建同样走分步初始化：重置步进状态（钩子是线程级的、
		// 不重装，runInitStep 会自动跳过），建成隐藏窗后投第一步。
		initAffinityIdx = 0
		initAllAffinity = true
		windowsShown = false
		initDone = false
		buildWindows()
		if mainHwnd != 0 {
			pPostMessage.Call(uintptr(mainHwnd), wmAppInit, 0, 0)
		}
		return 0
	case wmCommand:
		switch wParam {
		case idUnlockBtn:
			doUnlock()
		case idForgotBtn:
			setRecoverVisible(true)
		case idRecoverBtn:
			doRecover()
		case idBackBtn:
			setRecoverVisible(false)
		}
		return 0
	case wmTimer:
		if wParam == timerPoll {
			asyncRequest(core.IPCRequest{T: "status"}, true)
		} else if wParam == timerTick {
			tickTopmost()
			if dispFSM.Tick(time.Now()) {
				// 唤醒满 60 秒无物理输入 → 再次暗屏（远程再活跃也不续命，
				// 因为注入输入从不刷新 dispFSM 的物理输入时刻）。
				darken()
			}
			if !waitUntil.IsZero() && time.Now().Before(waitUntil) {
				sec := int(time.Until(waitUntil).Seconds()) + 1
				if inRecover {
					setText(ctlRecHint, fmt.Sprintf(S.WaitFmt, sec))
				} else {
					setText(ctlHint, fmt.Sprintf(S.WaitFmt, sec))
				}
			}
		}
		return 0
	case wmAppDisplay:
		// 物理输入把显示从暗屏唤醒：按当前视图露出控件并聚焦。
		applyVisibility()
		return 0
	case wmAppResult:
		pendingMu.Lock()
		r := pendingResult
		pendingResult = nil
		pendingMu.Unlock()
		applyResult(r)
		return 0
	case wmAppStatus:
		pendingMu.Lock()
		r := pendingStatus
		pendingStatus = nil
		pendingMu.Unlock()
		if r != nil && r.State == "Off" {
			// 关锁（本地解锁或远程关锁）：显示恢复正常，退出。
			dispFSM.OnUnlocked()
			pPostQuitMessage.Call(0)
		}
		return 0
	}
	r, _, _ := pDefWindowProc.Call(uintptr(hwnd), uintptr(message), wParam, lParam)
	return r
})

func main() {
	font, _, _ := pGetStockObject.Call(defaultGuiFont)
	hFont = font

	wc := wndClassEx{
		Size:       uint32(unsafe.Sizeof(wndClassEx{})),
		WndProc:    wndProcCb,
		Background: 5 + 1, // COLOR_WINDOW+1 占位，下面改纯黑画刷
		ClassName:  className,
	}
	if stock, _, _ := pGetStockObject.Call(4); stock != 0 { // BLACK_BRUSH = 4
		wc.Background = windows.Handle(stock)
	}
	if r, _, _ := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		// 类已注册（同会话重复拉起）时继续用
	}
	lockClient = ipcclient.New(dialLockPipe, onIPCResult)
	buildWindows()
	if len(windowsH) == 0 {
		os.Exit(1)
	}
	// 到此为止没有任何窗口被显示。投出第一步分步初始化后立刻进入
	// 消息循环：捕获排除/装钩子/hello/定时器都在循环里逐步完成，
	// 步间照常泵消息（见 runInitStep）——初始化再慢，也慢在「还没有
	// 可见窗口」的阶段，Windows 无从判任何窗口「未响应」。
	if mainHwnd != 0 {
		pPostMessage.Call(uintptr(mainHwnd), wmAppInit, 0, 0)
	}
	var m msg
	for {
		r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if r == 0 || r == ^uintptr(0) {
			return
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 呈现节拍源：每拍调用 sink 一次（对应 MetalRendererSkeleton.present 的调用点）。
// 两条路：
// - DisplayLinkFrameTicker（真机／有屏主路）：CADisplayLink，iOS 与 macOS 14+ 可用。
// - TimerFrameTicker（兜底路）：DispatchSourceTimer，无显示器环境可用，CI 可测。
// CI 只能验证 Timer 路与 DisplayLink 的启停状态；CADisplayLink 真实触发
// 须有屏真机，不在 CI 内冒充。

import Foundation
#if canImport(QuartzCore)
import QuartzCore
#endif

/// 节拍接收方：每拍调用一次 tick()。
public protocol FrameTickSink: AnyObject {
    func tick()
}

/// DispatchSourceTimer 节拍（无显示器环境可用，CI 可测）。
public final class TimerFrameTicker {
    public weak var sink: FrameTickSink?
    public private(set) var tickCount = 0
    public private(set) var isRunning = false
    private var timer: DispatchSourceTimer?
    private let intervalSeconds: Double

    public init(intervalSeconds: Double = 1.0 / 60.0) {
        self.intervalSeconds = intervalSeconds
    }

    public func start() {
        guard !isRunning else { return }
        isRunning = true
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + intervalSeconds, repeating: intervalSeconds)
        timer.setEventHandler { [weak self] in
            guard let self = self, self.isRunning else { return }
            self.tickCount += 1
            self.sink?.tick()
        }
        timer.resume()
        self.timer = timer
    }

    public func stop() {
        isRunning = false
        timer?.cancel()
        timer = nil
    }
}

#if canImport(QuartzCore)
#if !os(macOS)
/// CADisplayLink 节拍（真机／有屏主路）。
/// 无显示器环境下不触发；CI 只验启停状态，不验触发次数。
/// 注意：macOS 没有独立的 CADisplayLink(target:selector:)（macOS 14+ 须从
/// NSView／NSWindow／NSScreen 取 displayLink），本无屏核心在 macOS 上不走此路，
/// macOS 只用 TimerFrameTicker；此类只在 iOS 上编译。
public final class DisplayLinkFrameTicker: NSObject {
    public weak var sink: FrameTickSink?
    public private(set) var tickCount = 0
    public private(set) var isRunning = false
    private var displayLink: CADisplayLink?

    public override init() {
        super.init()
    }

    public func start() {
        guard !isRunning else { return }
        let link = CADisplayLink(target: self, selector: #selector(step))
        link.add(to: .main, forMode: .common)
        displayLink = link
        isRunning = true
    }

    public func stop() {
        displayLink?.invalidate()
        displayLink = nil
        isRunning = false
    }

    @objc private func step() {
        tickCount += 1
        sink?.tick()
    }
}
#endif
#endif

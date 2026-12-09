// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 呈现节拍测试：Timer 路真实驱动（CI 可测）；CADisplayLink 路只验启停状态
// （无显示器环境下不触发，真实触发须有屏真机，不在 CI 内冒充）。

import XCTest
@testable import QFRemoteAppleRemoteCore

final class DisplayTickTests: XCTestCase {

    final class CountingSink: FrameTickSink {
        var count = 0
        func tick() { count += 1 }
    }

    func testTimerTicker_DrivesSink() {
        let sink = CountingSink()
        let ticker = TimerFrameTicker(intervalSeconds: 1.0 / 60.0)
        ticker.sink = sink
        XCTAssertFalse(ticker.isRunning)
        ticker.start()
        XCTAssertTrue(ticker.isRunning)
        let ticksReached = XCTestExpectation(description: "at least 10 ticks in 0.5s")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            if ticker.tickCount >= 10 { ticksReached.fulfill() }
        }
        wait(for: [ticksReached], timeout: 5)
        ticker.stop()
        XCTAssertFalse(ticker.isRunning)
        XCTAssertGreaterThanOrEqual(ticker.tickCount, 10)
        XCTAssertGreaterThanOrEqual(sink.count, 10)
        let countAfterStop = ticker.tickCount
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(ticker.tickCount, countAfterStop, "no ticks after stop")
    }

#if !os(macOS)
    func testDisplayLinkTicker_StartStopState() {
        let ticker = DisplayLinkFrameTicker()
        XCTAssertFalse(ticker.isRunning)
        ticker.start()
        XCTAssertTrue(ticker.isRunning)
        ticker.stop()
        XCTAssertFalse(ticker.isRunning)
    }
#endif
}

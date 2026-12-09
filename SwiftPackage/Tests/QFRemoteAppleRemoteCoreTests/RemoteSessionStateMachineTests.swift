// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选测试，未经编译验证；全部测试方法 NOT_RUN（本机无 Swift 工具链，
// swift／swiftc／xcodebuild 均不存在，测试进程从未建立）。静态阅读不等于执行结果。
import XCTest
@testable import QFRemoteAppleRemoteCore

/// 状态机分支覆盖：T01–T24 每条迁移一个测试方法，另加 3 项非法迁移否定测试。
/// 覆盖计数：27 个方法，0 执行，27 NOT_RUN。
final class RemoteSessionStateMachineTests: XCTestCase {
    private func assertTransition(_ id: String, from state: RemoteSessionState, on event: RemoteSessionEvent, to expected: RemoteSessionState, file: StaticString = #filePath, line: UInt = #line) {
        let transition = RemoteSessionStateMachine.transition(from: state, on: event)
        XCTAssertEqual(transition?.id, id, file: file, line: line)
        XCTAssertEqual(transition?.to, expected, file: file, line: line)
    }

    func testT01_OpenRequested_IdleToOpening() { assertTransition("T01", from: .idle, on: .openRequested, to: .opening) }
    func testT02_OpenRefusedAuth_IdleStaysIdle() { assertTransition("T02", from: .idle, on: .openRefusedAuth, to: .idle) }
    func testT03_OpenRefusedQuota_IdleStaysIdle() { assertTransition("T03", from: .idle, on: .openRefusedQuota, to: .idle) }
    func testT04_AckFirstFrameVerified_OpeningToLive() { assertTransition("T04", from: .opening, on: .ackCompletedFirstFrameVerified, to: .live) }
    func testT05_OpenTimedOut_OpeningToClosing() { assertTransition("T05", from: .opening, on: .openTimedOut, to: .closing) }
    func testT06_NotifyAckTimedOut_OpeningToClosing() { assertTransition("T06", from: .opening, on: .notifyAckTimedOut, to: .closing) }
    func testT07_ManualCloseRequested_OpeningToClosing() { assertTransition("T07", from: .opening, on: .manualCloseRequested, to: .closing) }
    func testT08_TransportFailedDuringOpening_OpeningStaysOpening() { assertTransition("T08", from: .opening, on: .transportFailedDuringOpening, to: .opening) }
    func testT09_ReconnectAttemptsExhausted_OpeningToClosing() { assertTransition("T09", from: .opening, on: .reconnectAttemptsExhausted, to: .closing) }
    func testT10_RTTFirstTimeout_LiveStaysLive() { assertTransition("T10", from: .live, on: .rttFirstTimeout, to: .live) }
    func testT11_RTTSecondTimeout_LiveStaysLive() { assertTransition("T11", from: .live, on: .rttSecondTimeout, to: .live) }
    func testT12_TransportLostInLive_LiveToOpening() { assertTransition("T12", from: .live, on: .transportLostInLive, to: .opening) }
    func testT13_IdleTimedOut_LiveToClosing() { assertTransition("T13", from: .live, on: .idleTimedOut, to: .closing) }
    func testT14_AbsoluteLimitReached_LiveToClosing() { assertTransition("T14", from: .live, on: .absoluteLimitReached, to: .closing) }
    func testT15_LeaseExpired_LiveToClosing() { assertTransition("T15", from: .live, on: .leaseExpired, to: .closing) }
    func testT16_ManualKill_LiveToClosing() { assertTransition("T16", from: .live, on: .manualKill, to: .closing) }
    func testT17_PongTimeoutsExceeded_LiveToClosing() { assertTransition("T17", from: .live, on: .pongTimeoutsExceeded, to: .closing) }
    func testT18_RefreshFailuresExceeded_LiveToClosing() { assertTransition("T18", from: .live, on: .refreshFailuresExceeded, to: .closing) }
    func testT19_ReconnectSucceeded_OpeningToLive() { assertTransition("T19", from: .opening, on: .reconnectSucceededFirstFrameVerified, to: .live) }
    func testT20_CleanupCompleted_ClosingToIdle() { assertTransition("T20", from: .closing, on: .cleanupCompleted, to: .idle) }
    func testT21_CleanupTimedOut_ClosingToIdle() { assertTransition("T21", from: .closing, on: .cleanupTimedOut, to: .idle) }
    func testT22_LeaseRenewed_LiveStaysLive() { assertTransition("T22", from: .live, on: .leaseRenewed, to: .live) }
    func testT23_DesktopHealthDead_LiveToClosing() { assertTransition("T23", from: .live, on: .desktopHealthDead, to: .closing) }
    func testT24_AuthorizationRevoked_LiveToClosing() { assertTransition("T24", from: .live, on: .authorizationRevoked, to: .closing) }

    func testIllegal_AckFromIdle_ReturnsNil() {
        XCTAssertNil(RemoteSessionStateMachine.transition(from: .idle, on: .ackCompletedFirstFrameVerified))
    }
    func testIllegal_CleanupFromLive_ReturnsNil() {
        XCTAssertNil(RemoteSessionStateMachine.transition(from: .live, on: .cleanupCompleted))
    }
    func testIllegal_OpenFromLive_ReturnsNil() {
        XCTAssertNil(RemoteSessionStateMachine.transition(from: .live, on: .openRequested))
    }
}

import Foundation
import XCTest
import AppleClientServices

final class ProductDirectoryFeedbackTests: XCTestCase {
    func testDirectoryTimeoutAndFailureHaveADeviceRetry() {
        XCTAssertEqual(ProductDirectoryFeedback.timedOut.message, "核对设备超时，请检查网络后重试。")
        XCTAssertEqual(ProductDirectoryFeedback.unavailable.message, "无法核对设备，未建立连接。请重试。")
        XCTAssertEqual(ProductDirectoryFeedback.timedOut.refreshTitle, "重新核对设备")
        XCTAssertEqual(ProductDirectoryFeedback.unavailable.refreshTitle, "重新核对设备")
    }

    func testNativeTransportTimeoutGetsDistinctRetryState() {
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(URLError(.timedOut)), .timedOut)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(URLError(.notConnectedToInternet)), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.notAdmitted), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.malformed), .unavailable)
    }

    func testCheckingEmptyAndReadyAreNotFrameRecovery() {
        let states: [ProductDirectoryFeedback] = [.needsRefresh, .checking, .empty, .available]
        XCTAssertEqual(states.map(\.message), [
            "先刷新已验证设备，再选一台查看。", "正在核对可查看设备…",
            "没有已验证、可查看的电脑。", "选择一台电脑查看。"
        ])
        XCTAssertTrue(states.allSatisfy { $0.refreshTitle == "刷新已验证设备" })
        XCTAssertTrue(states.allSatisfy { !$0.message.contains("恢复画面") })
    }
}

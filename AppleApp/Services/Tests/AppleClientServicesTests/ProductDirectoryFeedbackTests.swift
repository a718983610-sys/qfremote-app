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
        for code: URLError.Code in [.notConnectedToInternet, .networkConnectionLost] {
            let state = ProductDirectoryFeedback.afterDirectoryFailure(URLError(code))
            XCTAssertEqual(state.message, "核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。")
            XCTAssertEqual(state.refreshTitle, "重新核对设备")
            XCTAssertEqual(state.accessibilityAnnouncement, state.message)
        }
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(URLError(.serverCertificateUntrusted)), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.notAdmitted), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.malformed), .unavailable)
    }

    func testVerifiedCountAndDirectoryAnnouncements() {
        XCTAssertEqual(ProductDirectoryFeedback.afterVerifiedDirectory(count: 0), .empty)
        let listed = ProductDirectoryFeedback.afterVerifiedDirectory(count: 33)
        XCTAssertEqual(listed.message, "已核对 33 台可查看的电脑。请选择一台。")
        XCTAssertEqual(listed.accessibilityAnnouncement, listed.message)
        XCTAssertEqual(ProductDirectoryFeedback.checking.accessibilityAnnouncement, ProductDirectoryFeedback.checking.message)
        XCTAssertEqual(ProductDirectoryFeedback.timedOut.accessibilityAnnouncement, ProductDirectoryFeedback.timedOut.message)
        XCTAssertEqual(ProductDirectoryFeedback.empty.accessibilityAnnouncement, ProductDirectoryFeedback.empty.message)
        XCTAssertNil(ProductDirectoryFeedback.needsRefresh.accessibilityAnnouncement)
    }

    func testSameNameDeviceRowsKeepDistinctIDsAndReadOnlyAction() {
        let first = ProductDirectoryFeedback.deviceRow(name: "同名工作电脑", id: "pc-01")
        let second = ProductDirectoryFeedback.deviceRow(name: "同名工作电脑", id: "pc-02")
        XCTAssertEqual(first.action, "只读查看 同名工作电脑")
        XCTAssertEqual(first.identifier, "设备编号：pc-01")
        XCTAssertEqual(second.identifier, "设备编号：pc-02")
        XCTAssertEqual(first.accessibilityLabel, "只读查看，同名工作电脑，设备编号：pc-01")
        XCTAssertNotEqual(first.accessibilityLabel, second.accessibilityLabel)
        XCTAssertEqual(ProductDirectoryFeedback.sameNameHint, "如果设备同名，请核对名称下方的设备编号。")
    }

    func testCheckingEmptyAndReadyAreNotFrameRecovery() {
        let states: [ProductDirectoryFeedback] = [.needsRefresh, .checking, .empty, .available(count: 1)]
        XCTAssertEqual(states.map(\.message), [
            "先刷新已验证设备，再选一台查看。", "正在核对可查看设备…",
            "没有已验证、可查看的电脑。", "已核对 1 台可查看的电脑。请选择一台。"
        ])
        XCTAssertTrue(states.allSatisfy { $0.refreshTitle == "刷新已验证设备" })
        XCTAssertTrue(states.allSatisfy { !$0.message.contains("恢复画面") })
    }
}

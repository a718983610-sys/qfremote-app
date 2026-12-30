import Foundation
import XCTest
import AppleClientServices

final class ProductDirectoryFeedbackTests: XCTestCase {
    func testFirstFrameTimeoutExplainsOnlyManualRecovery() {
        let text = ProductDirectoryFeedback.firstFrameTimeoutMessage
        XCTAssertTrue(text.hasPrefix("等待首帧超时，未显示画面。"))
        XCTAssertTrue(text.contains(ProductDirectoryFeedback.viewRetryTitle))
        XCTAssertTrue(text.contains("再手动选择设备。不会自动重开画面。"))
        XCTAssertFalse(ProductDirectoryFeedback.Operation.initialView.failureMessage(for: URLError(.timedOut)).contains("首帧"))
    }

    func testStreamEndCopyDistinguishesPresentedFrameAndNamesManualRecovery() {
        let before = ProductDirectoryFeedback.streamEndMessage(showedFrame: false)
        let after = ProductDirectoryFeedback.streamEndMessage(showedFrame: true)
        XCTAssertTrue(before.hasPrefix("未收到可显示的首帧。"))
        XCTAssertTrue(after.hasPrefix("只读画面已关闭。"))
        for message in [before, after] {
            XCTAssertTrue(message.contains(ProductDirectoryFeedback.viewRetryTitle))
            XCTAssertTrue(message.contains("再手动选择设备。不会自动重开画面。"))
        }
    }


    func testDirectoryTimeoutAndFailureHaveADeviceRetry() {
        XCTAssertEqual(ProductDirectoryFeedback.timedOut.message, "核对设备超时，未显示设备列表。请检查网络，再点“重新核对设备”。 核对完成前，此页不显示设备列表；这不代表设备已被删除或解绑。")
        XCTAssertEqual(ProductDirectoryFeedback.unavailable.message, "设备列表未确认，未显示设备，也没有建立连接。可点“重新核对设备”重试。 核对完成前，此页不显示设备列表；这不代表设备已被删除或解绑。")
        XCTAssertEqual(ProductDirectoryFeedback.timedOut.refreshTitle, "重新核对设备")
        XCTAssertEqual(ProductDirectoryFeedback.unavailable.refreshTitle, "重新核对设备")
    }

    func testDirectoryRetryHintsStayScopedToRecoveryStates() {
        XCTAssertTrue(ProductDirectoryFeedback.unavailable.retryAccessibilityHint?.contains("未确认") == true)
        XCTAssertTrue(ProductDirectoryFeedback.timedOut.retryAccessibilityHint?.contains("超时") == true)
        XCTAssertTrue(ProductDirectoryFeedback.networkInterrupted.retryAccessibilityHint?.contains("网络") == true)
        XCTAssertEqual(ProductDirectoryFeedback.cancelled.retryAccessibilityHint,
                       "已取消。只重新核对列表，不会开启远程查看。")
        XCTAssertEqual(ProductDirectoryFeedback.interrupted.retryAccessibilityHint,
                       "上次核对已中断。只重新核对列表，不会开启远程查看。")
        let regular: [ProductDirectoryFeedback] = [
            .needsRefresh, .checking, .empty, .available(count: 1)
        ]
        for state in regular { XCTAssertNil(state.retryAccessibilityHint) }
    }

    func testOfficialHelpOnlyForDirectoryFailures() {
        for code: URLError.Code in [.badServerResponse, .timedOut, .notConnectedToInternet, .networkConnectionLost] {
            let state = ProductDirectoryFeedback.afterDirectoryFailure(URLError(code))
            XCTAssertTrue(state.offersOfficialFailureHelp)
            XCTAssertEqual(state.directoryFailureGuideURL?.absoluteString,
                           "https://qfremote.top/help/#directory-recovery")
        }
        for state: ProductDirectoryFeedback in [
            .needsRefresh, .checking, .empty, .available(count: 1), .cancelled, .interrupted
        ] {
            XCTAssertFalse(state.offersOfficialFailureHelp)
            XCTAssertNil(state.directoryFailureGuideURL)
        }
        XCTAssertEqual(AccountWebDestination.feedback.url?.absoluteString, "https://qfremote.top/help/#contact")
    }

    func testNativeTransportTimeoutGetsDistinctRetryState() {
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(URLError(.timedOut)), .timedOut)
        for code: URLError.Code in [.notConnectedToInternet, .networkConnectionLost] {
            let state = ProductDirectoryFeedback.afterDirectoryFailure(URLError(code))
            XCTAssertEqual(state.message, "核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。 核对完成前，此页不显示设备列表；这不代表设备已被删除或解绑。")
            XCTAssertEqual(state.refreshTitle, "重新核对设备")
            XCTAssertEqual(state.accessibilityAnnouncement, state.message)
        }
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(URLError(.serverCertificateUntrusted)), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.notAdmitted), .unavailable)
        XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(ProductNativeWire.Failure.malformed), .unavailable)
    }

    func testFailureCopyCannotMislabelInitialViewAsRecovery() {
        typealias Operation = ProductDirectoryFeedback.Operation
        XCTAssertEqual(Operation.directory.failureMessage, ProductDirectoryFeedback.timedOut.message)
        XCTAssertEqual(Operation.initialView.failureMessage, "本次只读查看未完成。请点“重新核对设备列表”，再选择设备。")
        XCTAssertEqual(Operation.resumeView.failureMessage, "未能恢复刚才的画面。请点“重新核对设备列表”，再选择设备。")
        for operation: Operation in [.initialView, .resumeView] {
            XCTAssertTrue(operation.failureMessage.contains(ProductDirectoryFeedback.viewRetryTitle))
            XCTAssertTrue(operation.failureMessage(for: URLError(.timedOut)).contains(ProductDirectoryFeedback.viewRetryTitle))
        }
    }

    func testVerifiedCountAndDirectoryAnnouncements() {
        XCTAssertEqual(ProductDirectoryFeedback.afterVerifiedDirectory(count: 0), .empty)
        let listed = ProductDirectoryFeedback.afterVerifiedDirectory(count: 33)
        XCTAssertEqual(listed.message, "已核对 33 台可查看的电脑。请选择一台。")
        XCTAssertEqual(listed.accessibilityAnnouncement, listed.message)
        for state: ProductDirectoryFeedback in [.checking, .empty, .available(count: 1), .cancelled] {
            XCTAssertFalse(state.message.contains("设备已被删除或解绑"))
        }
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
        XCTAssertEqual(first.idDisclosureAccessibilityLabel, "核对或复制编号：同名工作电脑，设备编号：pc-01")
        XCTAssertEqual(second.idDisclosureAccessibilityLabel, "核对或复制编号：同名工作电脑，设备编号：pc-02")
        XCTAssertNotEqual(first.accessibilityLabel, second.accessibilityLabel)
        XCTAssertEqual(ProductDirectoryFeedback.sameNameHint, "如果设备同名，请核对完整设备编号，不能只凭名称。")
    }

    func testSameNameGuidanceOnlyWhenDisplayedNamesMayBeConfused() {
        for distinct in [[], ["工作电脑"], ["工作电脑", "家用电脑"], [" ", "\n", "电脑"]] {
            XCTAssertNil(ProductDirectoryFeedback.sameNameHint(for: distinct))
        }
        for similar in [
            ["同名电脑", "同名电脑"], [" 工作电脑 ", "工作电脑"],
            ["Office", "OFFICE"], ["ＰＣ 01", "pc 01"],
            ["Office PC", "Office\u{3000}PC"],
        ] {
            XCTAssertEqual(ProductDirectoryFeedback.sameNameHint(for: similar),
                           ProductDirectoryFeedback.sameNameHint)
        }
    }

    func testDuplicateKeysIdentifyOnlyMatchingDeviceRows() {
        let names = ["Office PC", "ＯＦＦＩＣＥ　ＰＣ", "Home PC"]
        let duplicates = ProductDirectoryFeedback.similarNameKeys(names)
        XCTAssertEqual(duplicates.count, 1)
        for (index, name) in names.enumerated() {
            XCTAssertEqual(duplicates.contains(ProductDirectoryFeedback.deviceNameKey(name)), index < 2)
        }
    }

    func testEmptyGuidanceIsOnlyForVerifiedEmptyDirectory() {
        let verifiedEmpty = ProductDirectoryFeedback.afterVerifiedDirectory(count: 0)
        XCTAssertEqual(verifiedEmpty.refreshTitle, "重新核对设备")
        XCTAssertTrue(verifiedEmpty.emptyNextStep?.contains("同一账号") == true)
        XCTAssertTrue(verifiedEmpty.emptyNextStep?.contains("不会绑定设备") == true)
        for state: ProductDirectoryFeedback in [
            .needsRefresh, .checking, .unavailable, .timedOut, .networkInterrupted, .available(count: 1)
        ] {
            XCTAssertNil(state.emptyNextStep)
        }
    }

    func testFirstDeviceGuideIsOnlyAvailableAfterAVerifiedEmptyDirectory() {
        let empty = ProductDirectoryFeedback.afterVerifiedDirectory(count: 0)
        XCTAssertEqual(empty.firstDeviceGuideURL?.absoluteString, "https://qfremote.top/help/#qfcore-guide")
        for state: ProductDirectoryFeedback in [
            .needsRefresh, .checking, .unavailable, .timedOut, .networkInterrupted,
            .available(count: 1), .cancelled, .interrupted
        ] {
            XCTAssertNil(state.firstDeviceGuideURL)
        }
    }

    func testCancelledCheckStopsProgressAndCanBeExplicitlyRetried() {
        let state = ProductDirectoryFeedback.checking.endingCheck(.cancelled)
        XCTAssertEqual(state, .cancelled)
        XCTAssertEqual(state.accessibilityAnnouncement, "已取消设备核对，可重新核对设备。")
        XCTAssertEqual(state.refreshTitle, "重新核对设备")
        XCTAssertNil(state.emptyNextStep)
    }

    func testInterruptedCheckStopsProgressWithoutReplacingOtherStates() {
        let state = ProductDirectoryFeedback.checking.endingCheck(.interrupted)
        XCTAssertEqual(state, .interrupted)
        XCTAssertEqual(state.accessibilityAnnouncement, state.message)
        XCTAssertTrue(state.message.contains("请点“\(state.refreshTitle)”"))
        XCTAssertTrue(state.message.contains("不会自动连接"))
        XCTAssertTrue(state.message.contains("不代表设备已被删除或解绑"))
        XCTAssertEqual(state.refreshTitle, "重新核对设备")
        XCTAssertNil(state.emptyNextStep)
        for previous: ProductDirectoryFeedback in [.needsRefresh, .empty, .available(count: 3), .timedOut, .cancelled, .interrupted] {
            XCTAssertEqual(previous.endingCheck(.interrupted), previous)
            XCTAssertEqual(previous.endingCheck(.cancelled), previous)
        }
    }

    func testStoppedDirectoryCanReadRecoveryHelpWithoutBeingAFailure() {
        for state: ProductDirectoryFeedback in [.cancelled, .interrupted] {
            XCTAssertFalse(state.offersOfficialFailureHelp)
            XCTAssertNil(state.directoryFailureGuideURL)
            XCTAssertEqual(state.directoryStoppedGuideURL?.absoluteString,
                           "https://qfremote.top/help/#directory-recovery")
            XCTAssertNil(state.emptyNextStep)
            XCTAssertTrue(state.retryAccessibilityHint?.contains("不会开启远程查看") == true)
        }
        for state: ProductDirectoryFeedback in [
            .needsRefresh, .checking, .empty, .available(count: 1), .unavailable, .timedOut, .networkInterrupted
        ] {
            XCTAssertNil(state.directoryStoppedGuideURL)
        }
    }

    func testCheckingEmptyAndReadyAreNotFrameRecovery() {
        let states: [ProductDirectoryFeedback] = [.needsRefresh, .checking, .empty, .available(count: 1)]
        XCTAssertEqual(states.map(\.message), [
            "先刷新已验证设备，再选一台查看。", "正在核对可查看设备…",
            "没有已验证、可查看的电脑。", "已核对 1 台可查看的电脑。请选择一台。"
        ])
        XCTAssertEqual(states.map(\.refreshTitle), [
            "刷新已验证设备", "刷新已验证设备", "重新核对设备", "刷新已验证设备"
        ])
        XCTAssertTrue(states.allSatisfy { !$0.message.contains("恢复画面") })
    }
}

import XCTest
import AppleClientServices

final class SessionDisplayStateTests: XCTestCase {
    func testMainDocumentRejectsHTTPErrorNoContentAndUnsupportedResponse() {
        for status in [400, 401, 403, 404, 429, 500, 503, 599] {
            XCTAssertEqual(SessionPageIssue.response(isMainFrame: true, status: status,
                                                     canDisplay: true), .http(status))
        }
        for status in [204, 205] {
            XCTAssertEqual(SessionPageIssue.response(isMainFrame: true, status: status,
                                                     canDisplay: false), .emptyDocument)
        }
        XCTAssertEqual(SessionPageIssue.response(isMainFrame: true, status: 200,
                                                 canDisplay: false), .unsupportedDocument)
        XCTAssertTrue(SessionPageIssue.http(503).message.contains("503"))
        XCTAssertTrue(SessionPageIssue.http(403).message.contains("权限"))
    }

    func testSubframeFailureCannotReplaceTheSessionAndNormalResponsesDoNotImplyConnection() {
        for status in [nil, 200, 204, 404, 503] as [Int?] {
            XCTAssertNil(SessionPageIssue.response(isMainFrame: false, status: status, canDisplay: false))
            XCTAssertNil(SessionPageIssue.response(isMainFrame: false, status: status, canDisplay: true))
        }
        for status in [nil, 200, 206, 302, 304] as [Int?] {
            XCTAssertNil(SessionPageIssue.response(isMainFrame: true, status: status, canDisplay: true))
        }
    }

    func testProcessLossOrHTTPErrorExitsImmersionWithoutAutomaticRetry() {
        for issue in [SessionPageIssue.processTerminated, .http(503), .emptyDocument, .unsupportedDocument] {
            var state = SessionDisplayState()
            state.didLoadPage()
            state.toggleImmersion()
            state.didFail(issue.message)
            state.didFail("取消后到达的通用错误")
            state.didLoadPage()
            XCTAssertEqual(state.phase, .failure(issue.message))
            XCTAssertFalse(state.isImmersive)
            XCTAssertEqual(state.reloadToken, 0)
            state.retry()
            state.retry()
            XCTAssertEqual(state.phase, .loading)
            XCTAssertEqual(state.reloadToken, 1)
            state.didLoadPage()
            XCTAssertEqual(state.phase, .pageLoaded)
        }
    }

    func testToggleWhileLoadingDoesNotRequestReload() {
        var state = SessionDisplayState()
        XCTAssertEqual(state.phase, .loading)
        state.toggleImmersion()
        XCTAssertTrue(state.isImmersive)
        state.didLoadPage()
        XCTAssertTrue(state.isImmersive)
        state.toggleImmersion()
        XCTAssertEqual(state.phase, .pageLoaded)
        XCTAssertFalse(state.isImmersive)
        XCTAssertEqual(state.reloadToken, 0)
    }

    func testRotationSplitViewKeyboardAndLargeTypeDoNotRequestReload() {
        var state = SessionDisplayState()
        state.didLoadPage()
        // Synthetic viewport proposals, not a simulator or a live connection.
        let layouts: [(Double, Double, Bool, Bool, Bool)] = [
            (1024, 768, true, false, true), (768, 1024, true, false, false),
            (507, 684, true, false, false), (1024, 360, true, false, false),
            (1366, 1024, true, true, false), (932, 460, false, false, false),
            (900, 440, true, false, true), (899, 440, true, false, false),
            (.infinity, 768, true, false, false), (0, 0, true, false, false)
        ]
        for _ in 0..<100 {
            for (width, height, pad, large, expected) in layouts {
                XCTAssertEqual(state.usesSideRail(isPad: pad, width: width, height: height, accessibilitySize: large), expected)
                state.toggleImmersion()
                XCTAssertFalse(state.usesSideRail(isPad: pad, width: width, height: height, accessibilitySize: large))
                state.toggleImmersion()
            }
            XCTAssertEqual(state.phase, .pageLoaded)
            XCTAssertFalse(state.isImmersive)
            XCTAssertEqual(state.reloadToken, 0)
        }
    }

    func testFailureRevealsControlsAndLateLoadDoesNotHideError() {
        var state = SessionDisplayState()
        state.toggleImmersion()
        state.didFail("测试错误")
        state.didLoadPage()
        state.toggleImmersion()
        XCTAssertFalse(state.isImmersive)
        XCTAssertEqual(state.phase, .failure("测试错误"))
        XCTAssertEqual(state.reloadToken, 0)
    }

    func testRetryOnlyChangesTokenOncePerError() {
        var state = SessionDisplayState()
        state.retry()
        state.didLoadPage()
        state.retry()
        XCTAssertEqual(state.reloadToken, 0)
        for i in 1...3 {
            state.didFail("重试测试")
            state.retry()
            state.retry()
            XCTAssertEqual(state.phase, .loading)
            XCTAssertEqual(state.reloadToken, i)
        }
    }

    func testEscapeRestoresControlsBeforeDismissal() {
        var state = SessionDisplayState()
        state.toggleImmersion()
        XCTAssertFalse(state.shouldDismissOnEscape())
        XCTAssertFalse(state.isImmersive)
        XCTAssertTrue(state.shouldDismissOnEscape())
        XCTAssertEqual(state.reloadToken, 0)
    }

    func testNewPageDoesNotInheritPriorSelectionState() {
        var old = SessionDisplayState()
        old.didFail("上次错误")
        old.retry()
        old.toggleImmersion()
        let next = SessionDisplayState()
        XCTAssertNotEqual(old, next)
        XCTAssertEqual(next.phase, .loading)
        XCTAssertFalse(next.isImmersive)
        XCTAssertEqual(next.reloadToken, 0)
    }
}

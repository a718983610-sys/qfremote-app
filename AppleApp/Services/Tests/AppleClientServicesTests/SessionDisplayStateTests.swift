import XCTest
import AppleClientServices

final class SessionDisplayStateTests: XCTestCase {
    func testToolbarReservesRoomForControlsAndKeepsLargeTypeOffShortCanvas() {
        var state = SessionDisplayState()
        state.didLoadPage()
        XCTAssertEqual(state.toolbarLayout(width: 390, height: 844, accessibilitySize: true), .stacked)
        XCTAssertEqual(state.toolbarLayout(width: 844, height: 310, accessibilitySize: true), .actionsOnly)
        XCTAssertEqual(state.toolbarLayout(width: 1024, height: 359, accessibilitySize: true), .actionsOnly)
        XCTAssertEqual(state.toolbarLayout(width: 1024, height: 360, accessibilitySize: true), .stacked)
        XCTAssertEqual(state.toolbarLayout(width: .nan, height: 600, accessibilitySize: false), .actionsOnly)
        XCTAssertEqual(state.toolbarLayout(width: 230, height: 480, accessibilitySize: false), .actionsOnly)
        XCTAssertEqual(state.toolbarLayout(width: 300, height: 400, accessibilitySize: false), .inline)
        state.keyboardChanged(visible: true)
        XCTAssertEqual(state.toolbarLayout(width: 300, height: 400, accessibilitySize: false), .stacked)
        XCTAssertEqual(state.toolbarLayout(width: 300, height: 210, accessibilitySize: false), .actionsOnly)
        XCTAssertEqual(state.toolbarLayout(width: 320, height: 210, accessibilitySize: false), .inline)
        state.toggleImmersion()
        state.dismissLocalKeyboard()
        XCTAssertTrue(state.isImmersive)
        XCTAssertFalse(state.keyboardVisible)
        XCTAssertEqual(state.phase, .pageLoaded)
        XCTAssertEqual(state.reloadToken, 0)
    }

    func testFailureAndRetryKeepPriorDocumentInertUntilNewPageLoads() {
        var state = SessionDisplayState()
        XCTAssertFalse(state.acceptsLocalInput)
        state.didLoadPage()
        state.keyboardChanged(visible: true)
        XCTAssertTrue(state.keyboardVisible)
        state.didFail("主文档不可用")
        XCTAssertFalse(state.keyboardVisible)
        XCTAssertFalse(state.acceptsLocalInput)
        XCTAssertEqual(state.keyboardDismissals, 1)
        state.didFail("随后的取消")
        XCTAssertEqual(state.keyboardDismissals, 1)
        state.retry()
        XCTAssertFalse(state.acceptsLocalInput)
        state.keyboardChanged(visible: true)
        XCTAssertFalse(state.keyboardVisible)
        XCTAssertEqual(state.keyboardDismissals, 2)
        XCTAssertEqual(state.reloadToken, 1)
        state.didLoadPage()
        XCTAssertTrue(state.acceptsLocalInput)
        XCTAssertFalse(state.keyboardVisible)
    }

    func testInactiveThenBackgroundReleasesFocusOnceEvenWithPhysicalKeyboard() {
        var state = SessionDisplayState()
        state.didLoadPage()
        state.toggleImmersion()
        XCTAssertFalse(state.keyboardVisible)
        state.setSceneActive(false)
        state.setSceneActive(false)
        XCTAssertEqual(state.keyboardDismissals, 1)
        XCTAssertFalse(state.acceptsLocalInput)
        state.setSceneActive(true)
        XCTAssertTrue(state.acceptsLocalInput)
        XCTAssertFalse(state.keyboardVisible)
        XCTAssertTrue(state.isImmersive)
        XCTAssertEqual(state.phase, .pageLoaded)
        XCTAssertEqual(state.reloadToken, 0)
    }

    func testPageFinishingInBackgroundCannotReopenLocalEditor() {
        var state = SessionDisplayState()
        state.setSceneActive(false)
        state.didLoadPage()
        state.keyboardChanged(visible: true)
        XCTAssertFalse(state.acceptsLocalInput)
        XCTAssertFalse(state.keyboardVisible)
        state.setSceneActive(true)
        XCTAssertTrue(state.acceptsLocalInput)
        XCTAssertFalse(state.keyboardVisible)
        state.keyboardChanged(visible: true)
        XCTAssertTrue(state.keyboardVisible)
        state.dismissLocalKeyboard()
        state.keyboardChanged(visible: false)
        XCTAssertFalse(state.keyboardVisible)
        XCTAssertEqual(state.keyboardDismissals, 3)
        XCTAssertEqual(state.reloadToken, 0)
    }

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

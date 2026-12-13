import XCTest
import AppleClientServices

final class SessionDisplayStateTests: XCTestCase {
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

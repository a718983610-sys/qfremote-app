import XCTest
import AppleClientServices

final class SessionLoadingFeedbackTests: XCTestCase {
    func testHintRequiresTheCurrentWaitAndClearsOnNextAttempt() throws {
        var hint = SessionLoadingFeedback()
        XCTAssertEqual(SessionLoadingFeedback.hintDelay, .seconds(12))
        let active = try XCTUnwrap(hint.begin(active: true))
        XCTAssertFalse(hint.showsHint)
        hint.didWait(active)
        XCTAssertTrue(hint.showsHint)
        let next = try XCTUnwrap(hint.begin(active: true))
        XCTAssertFalse(hint.showsHint)
        hint.didWait(next)
        XCTAssertTrue(hint.showsHint)
    }

    func testLateTimerCannotLeakIntoNewAttemptOrDismissedCover() throws {
        var hint = SessionLoadingFeedback()
        let old = try XCTUnwrap(hint.begin(active: true))
        let retry = try XCTUnwrap(hint.begin(active: true))
        hint.didWait(old)
        XCTAssertFalse(hint.showsHint)
        hint.didWait(retry)
        XCTAssertTrue(hint.showsHint)
        XCTAssertNil(hint.begin(active: false))
        hint.didWait(retry)
        XCTAssertFalse(hint.showsHint)
    }

    func testForegroundRestartRequiresANewWaitAndRejectsOldCompletion() throws {
        var hint = SessionLoadingFeedback()
        let before = try XCTUnwrap(hint.begin(active: true))
        XCTAssertNil(hint.begin(active: false))
        let after = try XCTUnwrap(hint.begin(active: true))
        hint.didWait(before)
        XCTAssertFalse(hint.showsHint)
        hint.didWait(after)
        XCTAssertTrue(hint.showsHint)
    }
}

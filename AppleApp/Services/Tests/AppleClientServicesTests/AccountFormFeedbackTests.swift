import XCTest
import AppleClientServices

final class AccountFormFeedbackTests: XCTestCase {
    private typealias Form = AccountFormFeedback

    func testBlankAccountAlwaysTakesFocusEvenWhenPasswordWasAutofilled() {
        for username in ["", " \t\n", "　"] {
            for fromUsername in [true, false] {
                XCTAssertEqual(Form.nextField(username: username, hasPassword: true,
                                              fromUsername: fromUsername), .username)
            }
        }
    }

    func testNextNeverSubmitsAndGoOnlySubmitsACompleteForm() {
        for filled in [false, true] {
            XCTAssertEqual(Form.nextField(username: "fixture", hasPassword: filled,
                                          fromUsername: true), .password)
        }
        XCTAssertEqual(Form.nextField(username: "fixture", hasPassword: false), .password)
        XCTAssertNil(Form.nextField(username: "fixture", hasPassword: true))
    }

    func testRefreshAndSignOutDoNotFlashAnEmptyLoginForm() {
        XCTAssertTrue(Form.pending(.refresh).hidesEntry)
        XCTAssertTrue(Form.pending(.signOut).hidesEntry)
        XCTAssertFalse(Form.pending(.signIn).hidesEntry)
        XCTAssertFalse(Form.failed(.refresh).hidesEntry)
        XCTAssertFalse(Form.signedOut.hidesEntry)
        XCTAssertFalse(Form.idle.hidesEntry)
    }

    func testEachOperationHasDistinctInFlightFeedbackAndAnHonestFailure() throws {
        let operations: [Form.Operation] = [.signIn, .refresh, .signOut]
        var progress = Set<String>()
        for operation in operations {
            let waiting = Form.pending(operation)
            XCTAssertTrue(waiting.busy)
            XCTAssertFalse(waiting.isFailure)
            progress.insert(try XCTUnwrap(waiting.message))
            let failed = Form.failed(operation)
            XCTAssertFalse(failed.busy)
            XCTAssertTrue(failed.isFailure)
            XCTAssertNotNil(failed.message)
            XCTAssertNotEqual(failed.message, waiting.message)
            XCTAssertNotEqual(failed.message, Form.signedOut.message)
        }
        XCTAssertEqual(progress.count, operations.count)
        XCTAssertFalse(Form.signedOut.busy)
        XCTAssertFalse(Form.signedOut.isFailure)
        XCTAssertFalse(Form.idle.busy)
        XCTAssertNil(Form.idle.message)
    }
}

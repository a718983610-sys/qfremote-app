import XCTest
import AppleClientServices

final class TransferPolicyTests: XCTestCase {
    func testTransferContextRequiresAuthorizedLiveSession() throws {
        XCTAssertThrowsError(try TransferContext(sessionID: "fixture", authorized: true, live: false).validate())
        XCTAssertThrowsError(try TransferContext(sessionID: "", authorized: true, live: true).validate())
        XCTAssertThrowsError(try TransferContext(sessionID: "fixture", authorized: false, live: true).validate())
        XCTAssertNoThrow(try TransferContext(sessionID: "fixture", authorized: true, live: true).validate())
    }

    func testClipboardConflictRequiresConfirmation() {
        XCTAssertEqual(ClipboardReconciliation.compare(local: "a", incoming: "a"), .unchanged)
        XCTAssertEqual(ClipboardReconciliation.compare(local: "a", incoming: "b"), .confirmReplacement)
    }
}

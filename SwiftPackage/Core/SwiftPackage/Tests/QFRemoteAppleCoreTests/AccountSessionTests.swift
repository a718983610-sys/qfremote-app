import Foundation
import XCTest
@testable import QFRemoteAppleCore

final class AccountSessionTests: XCTestCase {
    func testSignedOutHasNoAccount() {
        XCTAssertNil(AccountSession.signedOut.accountID)
        XCTAssertEqual(AccountSession.signedOut.evaluated(at: Date(timeIntervalSince1970: 100)), .signedOut)
    }
    func testSessionExpiresAtExactBoundary() throws {
        let expiry = Date(timeIntervalSince1970: 200)
        let session = try AccountSession.signedIn(accountID: "synthetic-account", expiresAt: expiry)
        XCTAssertEqual(session.evaluated(at: expiry.addingTimeInterval(-0.001)), session)
        XCTAssertEqual(session.evaluated(at: expiry), .invalidated(accountID: "synthetic-account", reason: .expired, lastKnownExpiry: expiry))
    }
    func testEmptyAccountIsRejected() {
        XCTAssertThrowsError(try AccountSession.signedIn(accountID: " \n", expiresAt: Date()))
    }
    func testRevocationCannotBeUndoneByEvaluatingTime() {
        let revoked = AccountSession.invalidated(accountID: "synthetic-account", reason: .revoked, lastKnownExpiry: nil)
        XCTAssertEqual(revoked.evaluated(at: Date(timeIntervalSince1970: 1)), revoked)
    }
}

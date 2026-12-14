import Foundation
import XCTest
import QFRemoteAppleCore
import AppleClientServices

final class SignInNoticeTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    func testUpdatesAtExactSessionDeadline() throws {
        let end = now.addingTimeInterval(60)
        let session = try AccountSession.signedIn(accountID: "fixture", expiresAt: end)
        let valid = SignInNotice(session: session, at: now)
        XCTAssertEqual(valid.phase, .current)
        XCTAssertEqual(valid.redrawDates, [now, end])
        XCTAssertEqual(SignInNotice(session: session, at: end.addingTimeInterval(-1)).phase, .current)
        let expired = SignInNotice(session: session, at: end)
        XCTAssertEqual(expired.phase, .expired)
        XCTAssertEqual(expired.redrawDates, [end])
        XCTAssertTrue(expired.phase.guidance.contains("不代表会员到期"))
    }

    func testResumeUsesCurrentTimeAndDoesNotMutateAccount() throws {
        let end = now.addingTimeInterval(3)
        let session = try AccountSession.signedIn(accountID: "fixture", expiresAt: end)
        let later = end.addingTimeInterval(7200)
        let value = SignInNotice(session: session, at: later)
        XCTAssertEqual(value.phase, .expired)
        XCTAssertEqual(value.redrawDates, [later])
        XCTAssertEqual(session, .authenticated(accountID: "fixture", expiresAt: end))
    }

    func testRevokedAndUnconfirmedDoNotInferAnExpiry() {
        for reason in [SessionInvalidationReason.revoked, .unknown] {
            let session = AccountSession.invalidated(accountID: "fixture", reason: reason,
                                                     lastKnownExpiry: now.addingTimeInterval(120))
            let value = SignInNotice(session: session, at: now)
            XCTAssertEqual(value.phase, reason == .revoked ? .invalidated : .unconfirmed)
            XCTAssertEqual(value.redrawDates, [now])
        }
    }

    func testUnusableSnapshotDoesNotClaimSignedIn() {
        for session in [AccountSession.signedOut,
                        .authenticated(accountID: " ", expiresAt: now.addingTimeInterval(10)),
                        .authenticated(accountID: "fixture", expiresAt: Date(timeIntervalSince1970: .infinity))] {
            let value = SignInNotice(session: session, at: now)
            XCTAssertEqual(value.phase, .unconfirmed)
            XCTAssertEqual(value.redrawDates, [now])
        }
    }

    func testStatesAreReadableWithoutIconAndDoNotExposeIdentity() {
        let phases: [SignInNotice.Phase] = [.current, .expired, .invalidated, .unconfirmed]
        XCTAssertEqual(Set(phases.map(\.title)).count, phases.count)
        for phase in phases {
            XCTAssertTrue(phase.guidance.contains("退出登录"))
            XCTAssertFalse((phase.title + phase.guidance + phase.symbol).contains("fixture"))
            XCTAssertFalse(phase.symbol.isEmpty)
        }
    }
}

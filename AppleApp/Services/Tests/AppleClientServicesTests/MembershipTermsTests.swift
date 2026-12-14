import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class MembershipTermsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func sample(_ standard: EntitlementValidity, _ pro: EntitlementValidity,
                        session: AccountSession? = nil) throws -> VerifiedAccount {
        VerifiedAccount(session: session ?? .authenticated(accountID: "fixture", expiresAt: now.addingTimeInterval(600)),
                        membership: Membership(standard: MembershipLedger(validity: standard),
                                               pro: MembershipLedger(validity: pro)),
                        registry: try DeviceRegistry(devices: [], retentionOrder: []),
                        serverDeviceID: "sample", eligibleDeviceIDs: [],
                        signing: SigningLifecycle(verifiedExpiresAt: now.addingTimeInterval(5)))
    }

    func testTwoClocksAndSessionAreIndependent() throws {
        let earlier = now.addingTimeInterval(30), later = now.addingTimeInterval(900)
        let account = try sample(.until(later), .until(earlier))
        let value = try XCTUnwrap(MembershipTerms(account: account, at: now))
        XCTAssertEqual(value.standard, .until(later))
        XCTAssertEqual(value.pro, .until(earlier))
        XCTAssertEqual(value.updates, [now, earlier, now.addingTimeInterval(600)])
        XCTAssertEqual(MembershipTerms(account: account, at: earlier)?.pro, .elapsed)
        XCTAssertEqual(MembershipTerms(account: account, at: earlier)?.standard, .until(later))
        XCTAssertNil(MembershipTerms(account: account, at: now.addingTimeInterval(600)))
        XCTAssertEqual(account.membership.pro.validity, .until(earlier))
    }

    func testProSessionCapIsNotAnExpiryOrPermanentSale() throws {
        let cap = now.addingTimeInterval(600)
        let account = try sample(.until(cap), .until(cap))
        let value = try XCTUnwrap(MembershipTerms(account: account, at: now))
        XCTAssertEqual(value.standard, .until(cap))
        XCTAssertEqual(value.pro, .unconfirmed)
        XCTAssertEqual(value.updates, [now, cap])
        let permanent = try sample(.permanent, .permanent)
        let indefinite = try XCTUnwrap(MembershipTerms(account: permanent, at: now))
        XCTAssertEqual(indefinite.standard, .unconfirmed)
        XCTAssertEqual(indefinite.pro, .unconfirmed)
        XCTAssertFalse(indefinite.pro.description.contains("永久"))
    }

    func testMissingAndMalformedDoNotCreateDates() throws {
        for end in [Date.distantFuture, Date.distantPast, Date(timeIntervalSince1970: .infinity)] {
            let value = try XCTUnwrap(MembershipTerms(account: sample(.absent, .until(end)), at: now))
            XCTAssertEqual(value.standard, .absent)
            XCTAssertEqual(value.pro, .unconfirmed)
            XCTAssertEqual(value.updates.count, 2)
        }
    }

    func testDedupesTicksAndDoesNotReplayAfterResume() throws {
        let end = now.addingTimeInterval(60)
        let account = try sample(.until(end), .until(end))
        XCTAssertEqual(MembershipTerms(account: account, at: now)?.updates, [now, end, now.addingTimeInterval(600)])
        let later = now.addingTimeInterval(70)
        XCTAssertEqual(MembershipTerms(account: account, at: later)?.updates, [later, now.addingTimeInterval(600)])
        XCTAssertNil(MembershipTerms(account: account, at: now.addingTimeInterval(700)))
    }

    func testNoPrivateDetailsForUnconfirmedSessions() throws {
        for session in [AccountSession.signedOut,
                        .invalidated(accountID: "fixture", reason: .revoked, lastKnownExpiry: nil),
                        .authenticated(accountID: " ", expiresAt: now.addingTimeInterval(10)),
                        .authenticated(accountID: "fixture", expiresAt: Date(timeIntervalSince1970: .infinity))] {
            let account = try sample(.permanent, .permanent, session: session)
            XCTAssertNil(MembershipTerms(account: account, at: now))
        }
    }
}

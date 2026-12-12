import Foundation
import XCTest
@testable import QFRemoteAppleCore

final class SigningLifecycleTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func snapshot(hours: Double) -> SigningSnapshot {
        SigningLifecycle(verifiedExpiresAt: now.addingTimeInterval(hours * 3600)).assessed(at: now)
    }
    func test48HourBoundaryBeforeAtAfter() {
        XCTAssertEqual(snapshot(hours: 48 + 1.0 / 3600).timeState, .valid)
        XCTAssertEqual(snapshot(hours: 48).reminder, .settings48Hours)
        XCTAssertEqual(snapshot(hours: 48 - 1.0 / 3600).reminder, .settings48Hours)
    }
    func test24HourBoundaryBeforeAtAfter() {
        XCTAssertEqual(snapshot(hours: 24 + 1.0 / 3600).reminder, .settings48Hours)
        XCTAssertEqual(snapshot(hours: 24).reminder, .renew24Hours)
        XCTAssertEqual(snapshot(hours: 24 - 1.0 / 3600).reminder, .renew24Hours)
    }
    func test6HourBoundaryBeforeAtAfter() {
        XCTAssertEqual(snapshot(hours: 6 + 1.0 / 3600).reminder, .renew24Hours)
        XCTAssertEqual(snapshot(hours: 6).reminder, .urgent6Hours)
        XCTAssertEqual(snapshot(hours: 6 - 1.0 / 3600).reminder, .urgent6Hours)
    }
    func testExpiryBeforeAtAfter() {
        XCTAssertEqual(snapshot(hours: 1.0 / 3600).expectedCanLaunch, true)
        XCTAssertEqual(snapshot(hours: 0).timeState, .expired)
        XCTAssertEqual(snapshot(hours: 0).expectedCanLaunch, false)
        XCTAssertEqual(snapshot(hours: -1.0 / 3600).timeState, .expired)
    }
    func testMissingReliableExpiryRemainsUnknown() {
        let machine = SigningLifecycle(verifiedExpiresAt: nil)
        XCTAssertEqual(machine.assessed(at: now).state, .unknown)
        XCTAssertNil(machine.assessed(at: now).expectedCanLaunch)
        XCTAssertNil(machine.expiresAt)
        XCTAssertEqual(SigningLifecycle.freeRefreshInterval, 604800)
    }
    func testSuccessfulRenewalFromExpiredReturnsRenewedThenValid() throws {
        let expired = SigningLifecycle(verifiedExpiresAt: now.addingTimeInterval(-1))
        let transition = try expired.renewingSucceeded(verifiedExpiresAt: now.addingTimeInterval(604800), at: now)
        XCTAssertEqual(transition.eventState, .renewed)
        XCTAssertEqual(transition.after.state, .valid)
        XCTAssertEqual(transition.next.assessed(at: now).state, .valid)
        XCTAssertEqual(expired.assessed(at: now).state, .expired)
    }
    func testFailedRenewalPreservesExpiryAndUrgency() {
        let expiry = now.addingTimeInterval(3600)
        let machine = SigningLifecycle(verifiedExpiresAt: expiry)
        let transition = machine.renewingFailed(reason: .network, at: now)
        XCTAssertEqual(transition.eventState, .renewalFailed(.network))
        XCTAssertEqual(transition.next.expiresAt, expiry)
        XCTAssertEqual(transition.after.reminder, .urgent6Hours)
        XCTAssertEqual(transition.after.expectedCanLaunch, true)
    }
    func testFailureCannotHideActualExpirationOrCreateUnknownExpiry() {
        let expired = SigningLifecycle(verifiedExpiresAt: now)
        XCTAssertEqual(expired.renewingFailed(reason: .accountAuthentication, at: now).after.state, .expired)
        let unknown = SigningLifecycle(verifiedExpiresAt: nil).renewingFailed(reason: .unknown, at: now)
        XCTAssertEqual(unknown.after.timeState, .unknown)
        XCTAssertNil(unknown.after.expectedCanLaunch)
        XCTAssertNil(unknown.next.expiresAt)
    }
    func testInvalidRenewalDoesNotManufactureSevenDays() {
        let machine = SigningLifecycle(verifiedExpiresAt: nil)
        XCTAssertThrowsError(try machine.renewingSucceeded(verifiedExpiresAt: now, at: now))
        XCTAssertNil(machine.expiresAt)
    }
    func testSigningFailureRenewalAndReinstallationDoNotChangeMembershipClocks() throws {
        let membership = Membership(standard: MembershipLedger(validity: .until(now.addingTimeInterval(100)), source: .paid), pro: MembershipLedger(validity: .until(now.addingTimeInterval(50)), source: .points), points: 10)
        let original = membership
        let machine = SigningLifecycle(verifiedExpiresAt: now.addingTimeInterval(-1))
        _ = machine.renewingFailed(reason: .network, at: now)
        _ = try machine.renewingSucceeded(verifiedExpiresAt: now.addingTimeInterval(604800), at: now)
        _ = SigningLifecycle(verifiedExpiresAt: nil) // Recreated installation metadata, no purchase.
        XCTAssertEqual(membership, original)
        XCTAssertEqual(membership.effectiveTier(at: now.addingTimeInterval(50)), .standard)
        XCTAssertEqual(membership.effectiveTier(at: now.addingTimeInterval(100)), .none)
        XCTAssertEqual(membership.points, 10)
    }
}

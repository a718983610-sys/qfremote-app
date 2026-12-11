import XCTest
import QFRemoteAppleCore
import AppleClientServices

final class ClientAccountTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 100)
    private func records() throws -> DeviceRegistry {
        try DeviceRegistry(devices: [
            DeviceRecord(id: "fixture-a", platform: .android, boundAt: now),
            DeviceRecord(id: "fixture-b", platform: .iPad, boundAt: now.addingTimeInterval(1)),
            DeviceRecord(id: "fixture-c", platform: .iPhone, boundAt: now.addingTimeInterval(2))
        ])
    }

    func testStandardThirdMobileDeniedAcrossPlatforms() throws {
        let pool = try DeviceRegistry(devices: Array(try records().devices.prefix(2)))
        XCTAssertEqual(pool.bindingDecision(id: "fixture-third", platform: .iPhone, tier: .standard),
                       .denied(.poolFull(pool: .mobile, limit: 2, count: 2)))
    }

    func testProExplicitUnlimited() throws {
        XCTAssertEqual(try records().bindingDecision(id: "fixture-fourth", platform: .iPad, tier: .pro), .allowed(.unlimited))
    }

    func testDowngradeKeepsHistoryAndUpgradeNeedsEligibility() throws {
        let old = try records()
        let downgraded = old.reconciled(for: .standard) { _ in true }
        XCTAssertEqual(downgraded.devices.map(\.id), old.devices.map(\.id))
        XCTAssertEqual(downgraded.devices.last?.access, .quotaPaused)
        XCTAssertEqual(downgraded.reconciled(for: .pro) { $0.id != "fixture-c" }.devices.last?.access, .revalidationPaused)
        XCTAssertEqual(downgraded.reconciled(for: .pro) { _ in true }.devices.last?.access, .active)
    }

    func testSigningExpiryDoesNotChangeMembershipOrGrantUnknownTarget() throws {
        let membership = Membership(pro: MembershipLedger(validity: .permanent, source: .activity))
        let account = VerifiedAccount(session: try .signedIn(accountID: "fixture-account", expiresAt: now.addingTimeInterval(100)),
                                      membership: membership, registry: try records(), serverDeviceID: "fixture-b",
                                      eligibleDeviceIDs: ["fixture-b"], signing: SigningLifecycle(verifiedExpiresAt: now.addingTimeInterval(-1)))
        XCTAssertEqual(account.signing.assessed(at: now).expectedCanLaunch, false)
        XCTAssertEqual(account.membership.effectiveTier(at: now), .pro)
        XCTAssertFalse(account.canSelectRemoteTarget("fixture-c", at: now))
        XCTAssertTrue(account.canSelectRemoteTarget("fixture-b", at: now))
    }
}

import XCTest
import QFRemoteAppleCore
@testable import AppleClientServices

@MainActor final class DeviceSlotUsageTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func read(_ slots: String?, trial: Bool = true, pro: Bool = false,
                      lifetime: Double = 600) throws -> VerifiedAccount {
        let fields = slots.map { ",\"slots\":\($0)" } ?? ""
        let trialEnd = trial ? "1800000300000" : "null"
        let proEnd = pro ? "1800000120000" : "null"
        let data = Data("""
        {"ok":true,"username":"fixture","trialExpiresMs":\(trialEnd),
         "entitlement":{"proActive":\(pro),"proUntil":\(proEnd)}\(fields)}
        """.utf8)
        let credential = ShortCredential(bearer: "fixture", expiresAt: now.addingTimeInterval(lifetime),
                                         deviceID: "local-fixture")
        return try LiveNativeAccountAPI.mapMe(data: data, credential: credential, now: now)
    }

    func testRealZeroAndOccupiedMobileDoNotCreateDevices() throws {
        let account = try read(#"{"pcUsed":0,"pc":0,"pcMax":2,"mobileUsed":2,"mobile":2,"mobileMax":2}"#)
        let usage = try XCTUnwrap(account.slotUsage)
        XCTAssertEqual(usage.computer, 0)
        XCTAssertEqual(usage.mobile, 2)
        XCTAssertEqual(usage.recordedAt, now)
        XCTAssertEqual(account.quota(pool: .computer, at: now), .limited(2))
        XCTAssertTrue(account.registry.devices.isEmpty)
        XCTAssertTrue(account.eligibleDeviceIDs.isEmpty)
        XCTAssertFalse(account.canSelectRemoteTarget("local-fixture", at: now))
    }

    func testLegacyAndCurrentFieldsCanArriveIndependently() throws {
        let legacy = try XCTUnwrap(read(#"{"pc":2,"mobile":0}"#).slotUsage)
        XCTAssertEqual(legacy.computer, 2)
        XCTAssertEqual(legacy.mobile, 0)
        let single = try XCTUnwrap(read(#"{"mobileUsed":1}"#).slotUsage)
        XCTAssertNil(single.computer)
        XCTAssertEqual(single.mobile, 1)
    }

    func testBadOrContradictoryFieldDoesNotEraseOtherPool() throws {
        for value in ["false", "true", "null", #""0""#, "-1", "1.5", "9007199254740992", "{}", "[]", "2"] {
            let usage = try XCTUnwrap(read(#"{"pcUsed":\#(value),"pc":1,"mobileUsed":0}"#).slotUsage)
            XCTAssertNil(usage.computer, value)
            XCTAssertEqual(usage.mobile, 0)
        }
        let invalidAlias = try XCTUnwrap(read(#"{"pcUsed":1,"mobileUsed":1,"mobile":false}"#).slotUsage)
        XCTAssertEqual(invalidAlias.computer, 1)
        XCTAssertNil(invalidAlias.mobile)
    }

    func testMissingOrDamagedReportNeverBecomesZeroOrBreaksAccountRead() throws {
        for field: String? in [nil, "null", "false", "[]", "{}", #"{"pcMax":2,"mobileMax":2}"#] {
            let account = try read(field)
            XCTAssertNil(account.slotUsage)
            XCTAssertEqual(account.effectiveTier(at: now), .standard)
        }
    }

    func testProUsageIsNeitherClampedNorCarriedAcrossDowngrade() throws {
        let account = try read(#"{"pcUsed":8,"mobileUsed":3,"pcMax":null,"mobileMax":null}"#, pro: true)
        let usage = try XCTUnwrap(account.slotUsage)
        XCTAssertEqual(usage.computer, 8)
        XCTAssertEqual(usage.mobile, 3)
        XCTAssertEqual(account.quota(pool: .mobile, at: now), .unlimited)
        XCTAssertTrue(usage.isCurrent(at: now))
        XCTAssertTrue(usage.isCurrent(at: now.addingTimeInterval(119)))
        XCTAssertFalse(usage.isCurrent(at: now.addingTimeInterval(120)))
        XCTAssertEqual(account.effectiveTier(at: usage.validUntil), .standard)
    }

    func testSessionExpiryClockRewindAndNoActiveMembership() throws {
        let fields = #"{"pcUsed":3,"mobileUsed":0}"#
        let usage = try XCTUnwrap(read(fields, lifetime: 60).slotUsage)
        XCTAssertEqual(usage.computer, 3) // Do not hide historical excess or infer availability.
        XCTAssertEqual(usage.validUntil, now.addingTimeInterval(60))
        XCTAssertFalse(usage.isCurrent(at: now.addingTimeInterval(-1)))
        XCTAssertFalse(usage.isCurrent(at: usage.validUntil))
        XCTAssertNil(try read(fields, trial: false).slotUsage)
        XCTAssertNil(try read(fields, lifetime: 0).slotUsage)
        XCTAssertNil(try read(nil).slotUsage)
    }
}

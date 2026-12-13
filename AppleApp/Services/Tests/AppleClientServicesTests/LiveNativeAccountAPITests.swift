import XCTest
@testable import AppleClientServices
import QFRemoteAppleCore

@MainActor final class LiveNativeAccountAPITests: XCTestCase {
    private func credential(now: Date) -> ShortCredential {
        ShortCredential(bearer: "sid=abc", expiresAt: now.addingTimeInterval(3600), deviceID: "dev-1")
    }

    func testMapMeProAndStandard() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let proMs = (now.timeIntervalSince1970 + 86400) * 1000
        let keyMs = (now.timeIntervalSince1970 + 30 * 86400) * 1000
        let json = """
        {"ok":true,"username":"alice","hasKey":true,"keyLifecycle":"activated","keyPlan":"d30","keyExpiresMs":\(keyMs),
         "keyDurationHours":720,"trialExpiresMs":null,
         "entitlement":{"proActive":true,"proUntil":\(proMs),"pcMax":null,"mobileMax":null}}
        """
        let account = try LiveNativeAccountAPI.mapMe(data: Data(json.utf8),
                                                     credential: credential(now: now), now: now)
        XCTAssertEqual(account.effectiveTier(at: now), .pro)
        XCTAssertEqual(account.membership.standard.validity, .until(now.addingTimeInterval(30 * 86400)))
        XCTAssertEqual(account.quota(pool: .computer, at: now), .unlimited)
        XCTAssertEqual(account.serverDeviceID, "dev-1")
        XCTAssertTrue(account.registry.devices.isEmpty)
    }

    func testMapMeTrialOnlyAndForceLogout() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let trialMs = (now.timeIntervalSince1970 + 3600) * 1000
        let json = """
        {"ok":true,"username":"bob","hasKey":false,"keyExpiresMs":null,
         "keyDurationHours":null,"trialExpiresMs":\(trialMs),
         "entitlement":{"proActive":false,"proUntil":null,"pcMax":2,"mobileMax":2}}
        """
        let account = try LiveNativeAccountAPI.mapMe(data: Data(json.utf8),
                                                     credential: credential(now: now), now: now)
        XCTAssertEqual(account.effectiveTier(at: now), .standard)
        XCTAssertEqual(account.quota(pool: .mobile, at: now), .limited(2))

        let forced = #"{"ok":true,"username":"bob","forceLogout":true}"#
        XCTAssertThrowsError(try LiveNativeAccountAPI.mapMe(data: Data(forced.utf8),
                                                            credential: credential(now: now), now: now))
    }

    func testMapMeRejectsGarbage() {
        let now = Date()
        XCTAssertThrowsError(try LiveNativeAccountAPI.mapMe(data: Data("{}".utf8),
                                                            credential: credential(now: now), now: now))
    }

    private let instant = Date(timeIntervalSince1970: 1_800_000_000)

    private func mapped(_ fields: String) throws -> VerifiedAccount {
        let data = Data("{\"ok\":true,\"username\":\"member\",\(fields)}".utf8)
        return try LiveNativeAccountAPI.mapMe(data: data, credential: credential(now: instant), now: instant)
    }

    func testOnlyActivatedPermanentCountsAndTrialIsIndependent() throws {
        let key = #""hasKey":true,"keyPlan":"permanent","keyExpiresMs":null,"keyDurationHours":null"#
        for lifecycle in ["unactivated", "expired", "revoked"] {
            let account = try mapped(key + ",\"keyLifecycle\":\"\(lifecycle)\"")
            XCTAssertEqual(account.effectiveTier(at: instant), .none)
        }
        XCTAssertEqual(try mapped(key).effectiveTier(at: instant), .none)
        XCTAssertEqual(try mapped(key + #","keyLifecycle":"activated""#).membership.standard.validity, .permanent)
        let trial = try mapped(key + #","keyLifecycle":"unactivated","trialExpiresMs":1800000010000"#)
        XCTAssertEqual(trial.effectiveTier(at: instant), .standard)
        XCTAssertEqual(trial.effectiveTier(at: instant.addingTimeInterval(10)), .none)
    }

    func testInactiveKeysWithFutureDatesCannotRegrantAccess() throws {
        let account = try mapped(#""hasKey":true,"keyPlan":"d7","keyLifecycle":"revoked","keyExpiresMs":1800000010000"#)
        XCTAssertEqual(account.quota(pool: .mobile, at: instant), .limited(0))
        let reward = try mapped(#""hasKey":true,"keyPlan":"reward3","keyLifecycle":"activated","keyExpiresMs":1800000010000"#)
        XCTAssertEqual(reward.membership.standard.source, .activity)
        XCTAssertEqual(reward.quota(pool: .computer, at: instant), .limited(2))
    }

    func testExpiredProCannotBorrowSessionTime() throws {
        for ms in [1_799_999_999_999, 1_800_000_000_000] {
            let account = try mapped(#""trialExpiresMs":1800000010000,"entitlement":{"proActive":true,"proUntil":\#(ms)}"#)
            XCTAssertEqual(account.effectiveTier(at: instant), .standard)
            XCTAssertEqual(account.quota(pool: .mobile, at: instant), .limited(2))
        }
        XCTAssertThrowsError(try mapped(#""entitlement":{"proActive":true,"proUntil":"bad"}"#))
        XCTAssertThrowsError(try mapped(#""entitlement":{"proActive":true}"#))
        XCTAssertThrowsError(try mapped(#""entitlement":{"proActive":1,"proUntil":null}"#))
        let bounded = try mapped(#""entitlement":{"proActive":true,"proUntil":null}"#)
        XCTAssertEqual(bounded.membership.pro.validity, .until(instant.addingTimeInterval(3600)))
    }

    func testReadoutTracksBothLedgersAndStopsAtSessionExpiry() throws {
        let account = try mapped(#""trialExpiresMs":1800000020000,"entitlement":{"proActive":true,"proUntil":1800000010000}"#)
        let due = [0, 10, 20, 3600].map { instant.addingTimeInterval(Double($0)) }
        XCTAssertEqual(account.membershipReviewDates(from: instant), due)
        XCTAssertEqual(account.displayedMembership(at: due[0]), .pro)
        XCTAssertEqual(account.displayedMembership(at: due[1]), .standard)
        XCTAssertEqual(account.displayedMembership(at: due[2]), MembershipTier.none)
        XCTAssertNil(account.displayedMembership(at: due[3]))
        let permanent = try mapped(#""hasKey":true,"keyLifecycle":"activated","keyPlan":"permanent","keyExpiresMs":null"#)
        XCTAssertNil(permanent.displayedMembership(at: due[3]))
    }
}

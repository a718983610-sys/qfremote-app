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
        {"ok":true,"username":"alice","hasKey":true,"keyExpiresMs":\(keyMs),
         "keyDurationHours":720,"trialExpiresMs":null,
         "entitlement":{"proActive":true,"proUntil":\(proMs),"pcMax":null,"mobileMax":null}}
        """
        let account = try LiveNativeAccountAPI.mapMe(data: Data(json.utf8),
                                                     credential: credential(now: now), now: now)
        XCTAssertEqual(account.effectiveTier(at: now), .pro)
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
}

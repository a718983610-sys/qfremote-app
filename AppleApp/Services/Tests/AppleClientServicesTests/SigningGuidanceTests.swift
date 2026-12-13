import Foundation
import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class SigningGuidanceTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    func testMissingOrInvalidExpiryNeverStartsASevenDayClock() {
        for expiry: Date? in [nil, Date(timeIntervalSince1970: .infinity)] {
            let lifecycle = SigningLifecycle(verifiedExpiresAt: expiry)
            XCTAssertEqual(SigningGuidance.reviewDates(for: lifecycle, from: now), [now])
            XCTAssertNil(SigningGuidance(lifecycle, at: now).reminder)
            XCTAssertNil(SigningGuidance(lifecycle, at: now).failure)
        }
    }

    func testEachVisibleChangeHasOneFutureRedraw() {
        let expiry = now.addingTimeInterval(7 * 86400)
        let life = SigningLifecycle(verifiedExpiresAt: expiry)
        let dates = SigningGuidance.reviewDates(for: life, from: now)
        let boundaries = [48, 24, 6, 0].map { expiry.addingTimeInterval(-Double($0) * 3600) }
        XCTAssertEqual(dates, [now] + boundaries)
        XCTAssertNil(SigningGuidance(life, at: now).reminder)
        for (index, token) in ["48 小时", "24 小时", "6 小时", "已到期"].enumerated() {
            let date = boundaries[index]
            let before = SigningGuidance(life, at: date.addingTimeInterval(-1))
            let atBoundary = SigningGuidance(life, at: date)
            XCTAssertNotEqual(before.reminder, atBoundary.reminder)
            XCTAssertTrue(atBoundary.reminder?.contains(token) == true)
            XCTAssertEqual(SigningGuidance.reviewDates(for: life, from: date), Array(boundaries[index...]))
        }
        let later = expiry.addingTimeInterval(10)
        XCTAssertEqual(SigningGuidance.reviewDates(for: life, from: later), [later])
        XCTAssertTrue(SigningGuidance(life, at: later).reminder?.contains("已到期") == true)
    }

    func testRenewalErrorsDoNotHideUrgencyOrExpiredState() throws {
        let expiry = now.addingTimeInterval(3600)
        let life = SigningLifecycle(verifiedExpiresAt: expiry)
        let cases: [(SigningFailureReason, String)] = [
            (.accountAuthentication, "账户"), (.network, "网络"), (.signingService, "签名服务"),
            (.deviceLimit, "设备数量"), (.unknown, "具体原因")
        ]
        for (reason, hint) in cases {
            let failed = life.renewingFailed(reason: reason, at: now).next
            let soon = SigningGuidance(failed, at: now)
            XCTAssertTrue(soon.reminder?.contains("6 小时") == true)
            XCTAssertTrue(soon.failure?.contains(hint) == true)
            let expired = SigningGuidance(failed, at: expiry)
            XCTAssertTrue(expired.reminder?.contains("已到期") == true)
            XCTAssertEqual(expired.failure, soon.failure)
            let renewed = try failed.renewingSucceeded(verifiedExpiresAt: expiry.addingTimeInterval(604800), at: expiry).next
            XCTAssertNil(SigningGuidance(renewed, at: expiry).failure)
            XCTAssertNil(SigningGuidance(renewed, at: expiry).reminder)
        }
    }

    func testFailureWithoutExpiryStaysActionableWithoutInventingDeadline() {
        let failed = SigningLifecycle(verifiedExpiresAt: nil).renewingFailed(reason: .network, at: now).next
        let guidance = SigningGuidance(failed, at: now)
        XCTAssertNil(guidance.reminder)
        XCTAssertTrue(guidance.failure?.contains("AltServer") == true)
        XCTAssertEqual(SigningGuidance.reviewDates(for: failed, from: now), [now])
    }
}

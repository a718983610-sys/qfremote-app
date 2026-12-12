import Foundation
import XCTest
@testable import QFRemoteAppleCore

final class MembershipTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    func testTierProWinsWhileBothLedgersAreActive() {
        let value = Membership(standard: MembershipLedger(validity: .permanent, source: .paid), pro: MembershipLedger(validity: .until(now.addingTimeInterval(10)), source: .paid))
        XCTAssertEqual(value.effectiveTier(at: now), .pro)
        XCTAssertEqual(value.effectiveTier(at: now.addingTimeInterval(10)), .standard)
    }
    func testTierNoneWhenBothPeriodsHaveExpired() {
        let value = Membership(standard: MembershipLedger(validity: .until(now), source: .paid), pro: MembershipLedger(validity: .until(now.addingTimeInterval(-1)), source: .points))
        XCTAssertEqual(value.effectiveTier(at: now), .none)
    }
    func testSaleCatalogExactIntegerPricesAndNoPermanentProSKU() {
        XCTAssertEqual(StandardPlan.allCases.map { $0.priceFen }, [200, 600, 990, 1800])
        XCTAssertEqual(StandardPlan.allCases.map { $0.durationDays }, [1, 7, 30, nil])
        XCTAssertEqual(ProPlan.allCases.map { $0.priceFen }, [200, 600, 1800])
        XCTAssertEqual(ProPlan.allCases.map { $0.durationDays }, [1, 7, 30])
    }
    func testNewProPeriodStartsAtRedemptionAndLeavesBaseLedgerUnchanged() {
        let value = Membership(standard: MembershipLedger(validity: .until(now.addingTimeInterval(86400)), source: .paid), points: 2500)
        let next = value.replacingProPeriod(.sevenDays, redeemedAt: now)
        XCTAssertEqual(next.standard, value.standard)
        XCTAssertEqual(next.points, value.points)
        XCTAssertEqual(next.pro.validity, .until(now.addingTimeInterval(7 * 86400)))
        XCTAssertEqual(next.pro.source, .paid)
        XCTAssertEqual(value.pro.validity, .absent)
    }
    func testPointsExactly2000BuysSevenDaysWithoutChangingBase() throws {
        let value = Membership(standard: MembershipLedger(validity: .permanent, source: .paid), points: 2000)
        let next = try value.redeemingPointsForSevenDayPro(at: now)
        XCTAssertEqual(next.points, 0)
        XCTAssertEqual(next.pro.validity, .until(now.addingTimeInterval(604800)))
        XCTAssertEqual(next.pro.source, .points)
        XCTAssertEqual(next.standard, value.standard)
        XCTAssertEqual(value.points, 2000)
    }
    func testInsufficientPointsRejectWithoutMutation() {
        let value = Membership(points: 1999)
        XCTAssertThrowsError(try value.redeemingPointsForSevenDayPro(at: now)) {
            XCTAssertEqual($0 as? MembershipModelError, .insufficientPoints)
        }
        XCTAssertEqual(value.points, 1999)
        XCTAssertEqual(value.pro.validity, .absent)
    }
    func testActiveProQueuePolicyIsExplicitlyUnresolvedAndDoesNotSpendPoints() {
        let value = Membership(pro: MembershipLedger(validity: .until(now.addingTimeInterval(100)), source: .paid), points: 4000)
        XCTAssertThrowsError(try value.redeemingPointsForSevenDayPro(at: now)) {
            XCTAssertEqual($0 as? MembershipModelError, .activeProRequiresAuthoritativeQueuePolicy)
        }
        XCTAssertEqual(value.points, 4000)
        XCTAssertEqual(value.pro.source, .paid)
    }
    func testExistingActivityPermanentProIsRepresentableButNotForSale() {
        let value = Membership(pro: MembershipLedger(validity: .permanent, source: .activity))
        XCTAssertEqual(value.effectiveTier(at: now.addingTimeInterval(1000000)), .pro)
        XCTAssertEqual(ProPlan.allCases.count, 3)
    }
}

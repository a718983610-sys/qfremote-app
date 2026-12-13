import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class MembershipPriceRowTests: XCTestCase {
    func testStandardPriceAndDurationStayPaired() {
        let rows = MembershipPriceRow.standard
        XCTAssertEqual(rows.count, StandardPlan.allCases.count)
        XCTAssertEqual(rows.map(\.term), ["1 天", "7 天", "30 天", "永久"])
        XCTAssertEqual(rows.map(\.price), ["¥2", "¥6", "¥9.9", "¥18"])
        XCTAssertEqual(rows.map(\.spokenLabel), [
            "普通会员，1 天，2 元", "普通会员，7 天，6 元", "普通会员，30 天，9.9 元", "普通会员，永久，18 元"
        ])
    }

    func testProFeesAreUpgradesWithoutAPermanentOffer() {
        let rows = MembershipPriceRow.proUpgrade
        XCTAssertEqual(rows.count, ProPlan.allCases.count)
        XCTAssertEqual(rows.map(\.term), ["1 天", "7 天", "30 天"])
        XCTAssertEqual(rows.map(\.price), ["¥2", "¥6", "¥18"])
        XCTAssertEqual(rows.map(\.spokenLabel), [
            "Pro 升级费用，1 天，2 元", "Pro 升级费用，7 天，6 元", "Pro 升级费用，30 天，18 元"
        ])
    }

    func testRepeatedPricesHaveDistinctStableRowIdentities() {
        let rows = MembershipPriceRow.standard + MembershipPriceRow.proUpgrade
        XCTAssertEqual(rows.map(\.id), [
            "standard.1", "standard.7", "standard.30", "standard.permanent", "pro.1", "pro.7", "pro.30"
        ])
        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count)
    }
}

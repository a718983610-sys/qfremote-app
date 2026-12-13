import Foundation
import XCTest
@testable import AppleClientServices

final class AccountWebDestinationTests: XCTestCase {
    func testAllRoutesUseOnlyTheOfficialHTTPSOrigin() throws {
        let destinations = AccountWebDestination.allCases
        XCTAssertEqual(Set(destinations.map(\.id)).count, destinations.count)
        XCTAssertEqual(Set(destinations.map(\.title)).count, destinations.count)
        for destination in destinations {
            let url = try XCTUnwrap(destination.url)
            let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
            XCTAssertEqual(parts.scheme, "https")
            XCTAssertEqual(parts.host, "app.qfremote.top")
            XCTAssertNil(parts.user)
            XCTAssertNil(parts.password)
            XCTAssertNil(parts.query)
            XCTAssertNil(parts.port)
            if destination != .purchase { XCTAssertNil(parts.fragment) }
        }
    }

    func testEachActionLandsOnItsOwnEntry() {
        XCTAssertEqual(AccountWebDestination.register.url?.absoluteString, "https://app.qfremote.top/register")
        XCTAssertEqual(AccountWebDestination.purchase.url?.absoluteString, "https://app.qfremote.top/#purchase")
        XCTAssertEqual(AccountWebDestination.recovery.url?.absoluteString, "https://app.qfremote.top/appeal")
    }

    func testLoginOffersSupportEvenBeforeRegistrationAndKeepsPolicyLinksDistinct() {
        XCTAssertEqual(AccountWebDestination.allCases.map(\.id),
                       ["register", "purchase", "recovery", "support", "terms", "privacy"])
        XCTAssertEqual(AccountWebDestination.allCases.suffix(3).map(\.title),
                       ["联系客服", "用户协议", "隐私说明"])
    }

    func testSupportLandsOnGuestDocumentNotConsoleRedirectOrAPI() throws {
        let support = try XCTUnwrap(AccountWebDestination.allCases.first { $0.id == "support" })
        XCTAssertEqual(support.url?.absoluteString, "https://app.qfremote.top/support/")
    }

    func testPolicyLinksDoNotPassAccountDataOrImplyAnEffectiveVersion() {
        let links = AccountWebDestination.allCases.filter { ["terms", "privacy"].contains($0.id) }
        XCTAssertEqual(links.compactMap { $0.url?.absoluteString },
                       ["https://app.qfremote.top/terms", "https://app.qfremote.top/privacy"])
    }
}

import Foundation
import XCTest
@testable import AppleClientServices

final class AccountWebDestinationTests: XCTestCase {
    func testAllRoutesUseOnlyTheOfficialHTTPSOrigin() throws {
        XCTAssertEqual(Set(AccountWebDestination.allCases.map(\.id)).count, 5)
        for destination in AccountWebDestination.allCases {
            let url = try XCTUnwrap(destination.url)
            let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
            XCTAssertEqual(parts.scheme, "https")
            let isPublicHelp = destination == .feedback || destination == .recovery || destination == .closure
            XCTAssertEqual(parts.host, isPublicHelp ? "qfremote.top" : "app.qfremote.top")
            XCTAssertNil(parts.user)
            XCTAssertNil(parts.password)
            XCTAssertNil(parts.query)
            XCTAssertNil(parts.port)
        }
    }

    func testFeedbackDoesNotPromiseAnOnlineSubmission() {
        XCTAssertEqual(AccountWebDestination.feedback.title, "查看求助与反馈说明")
    }

    func testEachActionLandsOnItsOwnEntry() {
        XCTAssertEqual(AccountWebDestination.feedback.url?.absoluteString, "https://qfremote.top/help/#contact")
        XCTAssertEqual(AccountWebDestination.register.url?.absoluteString, "https://app.qfremote.top/register")
        XCTAssertEqual(AccountWebDestination.purchase.url?.absoluteString, "https://app.qfremote.top/#purchase")
        XCTAssertEqual(AccountWebDestination.recovery.url?.absoluteString, "https://qfremote.top/help/#account-recovery")
        XCTAssertEqual(AccountWebDestination.closure.url?.absoluteString, "https://qfremote.top/help/#account-closure")
    }

    func testFeedbackChecklistIsPublicAndSeparateFromTheContactPage() {
        let checklist = AccountWebDestination.feedbackChecklistURL
        XCTAssertEqual(checklist?.absoluteString, "https://qfremote.top/help/#feedback-privacy-checklist")
        XCTAssertNotEqual(checklist, AccountWebDestination.feedback.url)
        XCTAssertNil(checklist?.query)
    }
}

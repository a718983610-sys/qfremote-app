import XCTest
import AppleClientServices

final class AssistantDemoTests: XCTestCase {
    func testConsentAndUnknownDefault() throws {
        XCTAssertThrowsError(try AssistantDemo.answer("如何连接", locallyAuthorized: false))
        XCTAssertEqual(try AssistantDemo.answer(" 如何连接 ", locallyAuthorized: true).review, .knownSetup)
        XCTAssertEqual(try AssistantDemo.answer("隐私说明", locallyAuthorized: true).review, .knownPrivacy)
        XCTAssertEqual(try AssistantDemo.answer("do something unknown", locallyAuthorized: true).review, .unknown)
    }
}

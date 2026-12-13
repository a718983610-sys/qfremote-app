import XCTest
import AppleClientServices

final class MembershipFeaturesTests: XCTestCase {
    func testCutoffAndUnavailableServer() throws {
        let date = ISO8601DateFormatter()
        let lastDayStart = try XCTUnwrap(date.date(from: "2029-12-31T16:00:00Z"))
        let cutoff = try XCTUnwrap(date.date(from: "2030-01-01T16:00:00Z"))
        XCTAssertEqual(ActivityAvailability.evaluate(now: lastDayStart, serverOpen: true), .open)
        XCTAssertEqual(ActivityAvailability.evaluate(now: lastDayStart, serverOpen: false), .notVerified)
        XCTAssertEqual(ActivityAvailability.evaluate(now: cutoff, serverOpen: nil), .ended)
        XCTAssertEqual(ActivityAvailability.evaluate(now: cutoff.addingTimeInterval(1), serverOpen: true), .ended)
        XCTAssertEqual(ActivityAvailability.evaluate(now: cutoff, serverOpen: true), .ended)
        XCTAssertEqual(ActivityAvailability.evaluate(now: cutoff.addingTimeInterval(-1), serverOpen: nil), .notVerified)
        XCTAssertEqual(ActivityAvailability.evaluate(now: cutoff.addingTimeInterval(-1), serverOpen: true), .open)
    }

    func testRedemptionCannotChooseTheAmountOrTerm() {
        let intent = PointsRedemptionIntent(requestID: UUID())
        XCTAssertEqual(intent.points, 2000)
        XCTAssertEqual(intent.days, 7)
    }
}

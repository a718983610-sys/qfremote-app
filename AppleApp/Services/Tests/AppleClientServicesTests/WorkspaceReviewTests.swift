import Foundation
import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class WorkspaceReviewTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func fixture(_ id: String = "user-a", pro: Double? = 30,
                         session: Double = 120) throws -> VerifiedAccount {
        let validity = pro.map { EntitlementValidity.until(now.addingTimeInterval($0)) } ?? .permanent
        return VerifiedAccount(
            session: try .signedIn(accountID: id, expiresAt: now.addingTimeInterval(session)),
            membership: Membership(standard: .init(validity: .permanent), pro: .init(validity: validity)),
            registry: try DeviceRegistry(), serverDeviceID: "local-fixture", eligibleDeviceIDs: [],
            signing: SigningLifecycle(verifiedExpiresAt: nil))
    }

    private func review(_ account: VerifiedAccount?, offset: Double = 0,
                        checking: Bool = false) -> WorkspaceReview {
        WorkspaceReview(account: account, checking: checking, at: now.addingTimeInterval(offset))
    }

    func testProEndsFirstAndDoesNotResetFilePane() throws {
        let account = try fixture()
        let active = review(account)
        XCTAssertEqual(active.phase, .pro)
        XCTAssertNil(active.phase.notice)
        XCTAssertEqual(active.redrawDates, [now, now.addingTimeInterval(30), now.addingTimeInterval(120)])
        let expired = review(account, offset: 30)
        XCTAssertEqual(expired.phase, .ordinary)
        XCTAssertNil(expired.previewDeadline)
        XCTAssertEqual(expired.panelIdentity, active.panelIdentity)
        XCTAssertEqual(expired.redrawDates, [now.addingTimeInterval(30), now.addingTimeInterval(120)])
    }

    func testSessionWinsIncludingLongOrIndefinitePro() throws {
        for end: Double? in [120, 180, nil] {
            let account = try fixture(pro: end)
            let active = review(account)
            XCTAssertEqual(active.previewDeadline, now.addingTimeInterval(120))
            XCTAssertEqual(active.redrawDates, [now, now.addingTimeInterval(120)])
            let old = review(account, offset: 120)
            XCTAssertEqual(old.phase, .expired)
            XCTAssertNil(old.panelIdentity)
            XCTAssertNil(old.previewDeadline)
            XCTAssertEqual(old.redrawDates, [now.addingTimeInterval(120)])
        }
    }

    func testSwitchBetweenTwoProAccountsWithSameDatesResetsLocalState() throws {
        let a = review(try fixture())
        let b = review(try fixture("user-b"))
        XCTAssertEqual(a.previewDeadline, b.previewDeadline)
        XCTAssertNotEqual(a.panelIdentity, b.panelIdentity)
        XCTAssertNotEqual(a.panelIdentity, review(try fixture(session: 180)).panelIdentity)
        XCTAssertEqual(a.panelIdentity, review(try fixture(), offset: 1).panelIdentity)
    }

    func testCheckingDoesNotReuseAnOldProSnapshot() throws {
        let checking = review(try fixture(), checking: true)
        XCTAssertEqual(checking.phase, .checking)
        XCTAssertNil(checking.previewDeadline)
        XCTAssertNil(checking.panelIdentity)
        XCTAssertEqual(checking.redrawDates, [now])
        XCTAssertEqual(review(nil).phase, .signedOut)
        XCTAssertEqual(review(nil, checking: true).phase, .checking)
    }

    func testReturnFromBackgroundAfterBothDeadlines() throws {
        let resumed = review(try fixture(), offset: 3600)
        XCTAssertEqual(resumed.phase, .expired)
        XCTAssertNil(resumed.previewDeadline)
        XCTAssertNil(resumed.panelIdentity)
        XCTAssertEqual(resumed.redrawDates.count, 1)
    }

    func testNonProStatesHaveDistinctNoticesWithoutIdentity() {
        let states: [WorkspaceReview.Phase] = [.expired, .checking, .ordinary, .signedOut]
        let notices = states.compactMap { $0.notice }
        XCTAssertEqual(Set(notices).count, states.count)
        XCTAssertTrue(notices.allSatisfy { !$0.isEmpty && !$0.contains("user-a") && !$0.contains("已连接") })
    }
}

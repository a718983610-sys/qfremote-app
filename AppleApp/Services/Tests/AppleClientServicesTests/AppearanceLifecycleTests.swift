import Foundation
import XCTest
import AppleClientServices
import QFRemoteAppleCore

final class AppearanceLifecycleTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var machine = AppearanceLifecycle()
    private var choices = LocalAppearanceSettings()
    private let gold = "AppIconPro"

    private func account(_ id: String = "a", pro: TimeInterval? = 12,
                         session: TimeInterval = 50) throws -> VerifiedAccount {
        let validity: EntitlementValidity = pro.map { .until(now.addingTimeInterval($0)) } ?? .permanent
        return VerifiedAccount(
            session: try .signedIn(accountID: id, expiresAt: now.addingTimeInterval(session)),
            membership: Membership(standard: .init(validity: .permanent), pro: .init(validity: validity)),
            registry: try DeviceRegistry(devices: [], retentionOrder: []),
            serverDeviceID: "fixture", eligibleDeviceIDs: [], signing: SigningLifecycle(verifiedExpiresAt: nil))
    }

    @discardableResult
    private func step(_ user: VerifiedAccount?, offset: TimeInterval = 0, checking: Bool = false,
                      active: Bool = true, supported: Bool = true, icon: String? = nil,
                      retry: Bool = false) -> AppearancePolicy.IconAction? {
        let time = now.addingTimeInterval(offset)
        return machine.reconcile(.init(account: user, checking: checking, at: time), at: time,
                                 choices: &choices, active: active, supported: supported,
                                 current: icon, retry: retry)
    }

    private func chooseGold(_ user: VerifiedAccount) {
        step(user, icon: gold)
        choices.mode = .dark
        choices.setObsidian(true, tier: user.effectiveTier(at: now))
    }

    func testOnlyTheFirstActualProBoundarySchedulesARedraw() throws {
        for (pro, end, expected): (TimeInterval?, TimeInterval, TimeInterval)
            in [(2.5, 40, 2.5), (60, 17, 17), (nil, 50, 50), (12, 12, 12)] {
            let user = try account(pro: pro, session: end)
            let review = AppearanceReview(account: user, checking: false, at: now)
            let deadline = now.addingTimeInterval(expected)
            XCTAssertEqual(review.redrawDates(from: now), [now, deadline])
            XCTAssertEqual(review.redrawDates(from: deadline), [deadline])
            let expired = AppearanceReview(account: user, checking: false, at: deadline)
            XCTAssertNotEqual(expired.tier, .pro)
            XCTAssertNil(expired.proDeadline)
        }
    }

    func testLaunchAndCheckingAreNotAnInstructionToRestoreDefaultIcon() throws {
        XCTAssertNil(step(nil, checking: true, icon: gold))
        XCTAssertNil(step(try account(), checking: true))
        XCTAssertEqual(machine.feedback, .checking)
        XCTAssertNil(step(try account(), icon: gold))
        XCTAssertEqual(machine.feedback, .idle)
    }

    func testSameOwnerRefreshMasksProWithoutDestroyingChoices() throws {
        let user = try account()
        chooseGold(user)
        XCTAssertNil(step(nil, checking: true, icon: gold))
        let checking = AppearanceReview(account: nil, checking: true, at: now)
        XCTAssertEqual(machine.visible(choices, for: checking, at: now), LocalAppearanceSettings())
        XCTAssertTrue(choices.obsidian)
        XCTAssertNil(step(try account(pro: 25), offset: 2, icon: gold))
        XCTAssertEqual(choices.mode, .dark)
        XCTAssertTrue(choices.obsidian)
    }

    func testAnotherProOwnerNeverSeesUnreconciledSelections() throws {
        chooseGold(try account())
        let other = try account("b")
        let review = AppearanceReview(account: other, checking: false, at: now)
        XCTAssertEqual(machine.visible(choices, for: review, at: now), LocalAppearanceSettings())
        XCTAssertNil(step(other, icon: gold))
        XCTAssertEqual(choices, LocalAppearanceSettings())
    }

    func testFailedRevalidationRemovesTheScopedPreference() throws {
        chooseGold(try account())
        XCTAssertNil(step(nil, checking: true, icon: gold))
        XCTAssertEqual(step(nil, icon: gold), .change(nil))
        XCTAssertEqual(choices, LocalAppearanceSettings())
        machine.finish(try XCTUnwrap(machine.requestID), accepted: true, observed: nil)
        XCTAssertNil(step(nil))
        XCTAssertEqual(machine.feedback, .idle)
    }

    func testExpiryKeepsOrdinaryModeAndRefreshAfterExpiryDoesNotReselect() throws {
        let user = try account()
        chooseGold(user)
        XCTAssertNil(step(nil, offset: 11, checking: true, icon: gold))
        XCTAssertNil(step(try account(pro: 80), offset: 13, icon: gold))
        XCTAssertEqual(choices.mode, .dark)
        XCTAssertFalse(choices.obsidian)
        chooseGold(user)
        XCTAssertEqual(step(user, offset: 12, icon: gold), .change(nil))
        XCTAssertFalse(choices.obsidian)
        XCTAssertEqual(choices.mode, .dark)
    }

    func testInactiveSceneDoesNotPromptAndForegroundUsesCurrentTime() throws {
        let user = try account(pro: nil, session: 2)
        chooseGold(user)
        XCTAssertNil(step(user, offset: 3, active: false, icon: gold))
        XCTAssertFalse(choices.obsidian)
        XCTAssertEqual(step(user, offset: 4, icon: gold), .change(nil))
    }

    func testLateCallbackAfterExpiryRestoresOnlyAfterObservedSystemChange() throws {
        let user = try account()
        XCTAssertEqual(step(user), .change(gold))
        XCTAssertNil(step(user, offset: 14))
        XCTAssertNil(step(user, offset: 15, retry: true))
        XCTAssertEqual(machine.feedback, .changing)
        machine.finish(try XCTUnwrap(machine.requestID), accepted: true, observed: gold)
        XCTAssertEqual(step(user, offset: 16, icon: gold), .change(nil))
        machine.finish(try XCTUnwrap(machine.requestID), accepted: true, observed: nil)
        XCTAssertNil(step(user, offset: 17))
        XCTAssertEqual(machine.feedback, .idle)
    }

    func testSuccessCallbackWithoutMatchingReadbackNeedsExplicitRetry() throws {
        let user = try account()
        XCTAssertEqual(step(user), .change(gold))
        machine.finish(try XCTUnwrap(machine.requestID), accepted: true, observed: nil)
        XCTAssertNil(step(user))
        XCTAssertEqual(machine.feedback, .retry)
        XCTAssertNil(step(user, checking: true))
        XCTAssertNil(step(try account(pro: 40)))
        XCTAssertEqual(machine.feedback, .retry)
        XCTAssertNil(step(user, active: false, retry: true))
        XCTAssertEqual(step(user, retry: true), .change(gold))
        machine.finish(try XCTUnwrap(machine.requestID), accepted: true, observed: gold)
        XCTAssertNil(step(user, icon: gold))
        XCTAssertNil(machine.feedback.message)
    }

    func testStaleErrorDoesNotAttachToAnotherAccountOrReplayWhileChecking() throws {
        XCTAssertEqual(step(try account()), .change(gold))
        XCTAssertNil(step(nil, checking: true))
        machine.finish(try XCTUnwrap(machine.requestID), accepted: false, observed: nil)
        XCTAssertNil(step(nil, checking: true))
        XCTAssertEqual(machine.feedback, .checking)
        XCTAssertEqual(step(try account("b")), .change(gold))
        XCTAssertEqual(machine.feedback, .changing)
    }

    func testExpiredCallbackCannotAcknowledgeANewerManualRetry() throws {
        let user = try account()
        XCTAssertEqual(step(user), .change(gold))
        let first = try XCTUnwrap(machine.requestID)
        XCTAssertTrue(machine.finish(first, accepted: false, observed: nil))
        XCTAssertNil(step(user))
        XCTAssertEqual(machine.feedback, .retry)
        XCTAssertEqual(step(user, retry: true), .change(gold))
        let retry = try XCTUnwrap(machine.requestID)
        XCTAssertNotEqual(first, retry)
        XCTAssertFalse(machine.finish(first, accepted: true, observed: gold))
        XCTAssertEqual(machine.requestID, retry)
        XCTAssertNil(step(user))
        XCTAssertEqual(machine.feedback, .changing)
        XCTAssertTrue(machine.finish(retry, accepted: true, observed: gold))
        XCTAssertNil(step(user, icon: gold))
        XCTAssertEqual(machine.feedback, .idle)
    }

    func testUnsupportedAndUnconfirmedNeitherClaimSuccessNorAutoRetry() throws {
        XCTAssertNil(step(try account(), supported: false))
        XCTAssertEqual(machine.feedback, .unavailable)
        XCTAssertTrue(machine.feedback.message?.contains("不支持") == true)
        XCTAssertEqual(step(nil, icon: gold), .change(nil))
        machine.finish(try XCTUnwrap(machine.requestID), accepted: false, observed: gold)
        XCTAssertNil(step(nil, icon: gold))
        XCTAssertEqual(machine.feedback, .retry)
        XCTAssertTrue(machine.feedback.message?.contains("未确认") == true)
        XCTAssertNil(step(nil))
        XCTAssertEqual(machine.feedback, .idle)
    }
}

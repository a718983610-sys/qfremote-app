import Foundation
import XCTest
@testable import AppleClientServices

final class ProductViewForegroundTests: XCTestCase {
    @MainActor final class Fixture {
        let scope = ProductViewForeground.Scope(
            accountID: "fixture-account", loginGeneration: "login-1", deviceID: "one",
            bindingRevision: "binding-1", accessRevision: "rights-1")
        var now = ContinuousClock().now
        var current = true
        var requested: [UUID] = []
        var opens: [(UUID, String)] = []
        var canceled: [UUID] = []
        var closed: [ProductViewForeground.FrameID] = []
        var cleared = 0
        lazy var coordinator = ProductViewForeground(contract: .productSessionV1, ports: .init(
            current: { [unowned self] v in self.current && v == self.scope },
            revalidate: { [unowned self] id, _ in self.requested.append(id) },
            openReadOnly: { [unowned self] id, _, proof in
                self.opens.append((id, String(decoding: proof.withBytes { $0 }, as: UTF8.self)))
            },
            cancel: { [unowned self] id in self.canceled.append(id) },
            retire: { [unowned self] id in self.closed.append(id) },
            clear: { [unowned self] in self.cleared += 1 }),
            now: { [unowned self] in self.now })

        func stream(_ name: String = "old-stream", proof: String? = "one-time",
                    scope: ProductViewForeground.Scope? = nil) -> ProductViewForeground.Stream {
            .init(scope: scope ?? self.scope, mediaID: name, grantedUntil: now.advanced(by: .seconds(120)),
                  proof: proof.flatMap { ProductViewForeground.Proof(bytes: Array($0.utf8),
                    expiresAt: now.advanced(by: .seconds(90))) })
        }

        func begin(_ stream: ProductViewForeground.Stream? = nil) throws -> ProductViewForeground.FrameID {
            coordinator.enterForeground()
            return try XCTUnwrap(coordinator.admitExplicitView(stream ?? self.stream()))
        }

        func suspendAfterFrame() throws -> ProductViewForeground.FrameID {
            let frame = try begin()
            XCTAssertTrue(coordinator.didPresentDecodedFrame(frame, sequence: 1))
            coordinator.enterBackground()
            XCTAssertEqual(coordinator.phase, .suspended)
            return frame
        }

        func startResume() throws -> UUID {
            coordinator.enterForeground()
            return try XCTUnwrap(requested.last)
        }

        func permit(_ id: UUID, scope: ProductViewForeground.Scope? = nil) {
            coordinator.didRevalidate(id,
                lease: .init(scope: scope ?? self.scope, expiresAt: now.advanced(by: .seconds(90))))
        }
    }

    @MainActor func testNewViewRequiresExplicitGatewayModeAndPresence() async {
        let f = Fixture()
        let absent = ProductViewForeground()
        absent.enterForeground()
        XCTAssertNil(absent.admitExplicitView(f.stream()))
        XCTAssertNil(f.coordinator.admitExplicitView(f.stream()))
        f.coordinator.enterForeground()
        XCTAssertTrue(f.requested.isEmpty) // cold launch stays idle
    }

    @MainActor func testForegroundReopensOnceAndOnlyMarksFreshDecodedFrame() async throws {
        let f = Fixture(), old = try f.suspendAfterFrame()
        XCTAssertEqual(f.closed, [old]); XCTAssertGreaterThanOrEqual(f.cleared, 1)
        XCTAssertTrue(f.requested.isEmpty)
        let request = try f.startResume()
        f.coordinator.enterForeground()
        XCTAssertEqual(f.requested, [request])
        f.permit(request)
        f.permit(request)
        XCTAssertEqual(f.opens.map(\.1), ["one-time"])
        let replacement = try XCTUnwrap(f.coordinator.didOpenReadOnly(request, stream: f.stream("new", proof: "again")))
        XCTAssertEqual(f.coordinator.phase, .waitingForFreshFrame)
        XCTAssertFalse(f.coordinator.didPresentDecodedFrame(old, sequence: 100))
        XCTAssertFalse(f.coordinator.didPresentDecodedFrame(replacement, sequence: 0))
        XCTAssertEqual(f.coordinator.phase, .waitingForFreshFrame)
        XCTAssertTrue(f.coordinator.didPresentDecodedFrame(replacement, sequence: 2))
        XCTAssertEqual(f.coordinator.phase, .viewing)
        XCTAssertFalse(f.coordinator.didPresentDecodedFrame(replacement, sequence: 2))
    }

    @MainActor func testNoOldPictureOrNoProofNeverAutoResumes() async throws {
        for withoutProof in [false, true] {
            let f = Fixture()
            let id = try f.begin(f.stream(proof: withoutProof ? nil : "one-time"))
            if withoutProof { XCTAssertTrue(f.coordinator.didPresentDecodedFrame(id, sequence: 1)) }
            f.coordinator.enterBackground()
            f.coordinator.enterForeground()
            XCTAssertEqual(f.coordinator.phase, .idle)
            XCTAssertTrue(f.requested.isEmpty)
            XCTAssertEqual(f.closed, [id])
        }
    }

    @MainActor func testWrongAccountGenerationDeviceBindingOrEntitlementNeverOpens() async throws {
        let alternatives = [
            ["someone", "login-1", "one", "binding-1", "rights-1"],
            ["fixture-account", "login-2", "one", "binding-1", "rights-1"],
            ["fixture-account", "login-1", "other", "binding-1", "rights-1"],
            ["fixture-account", "login-1", "one", "binding-2", "rights-1"],
            ["fixture-account", "login-1", "one", "binding-1", "rights-2"]
        ]
        for a in alternatives {
            let f = Fixture()
            _ = try f.suspendAfterFrame()
            let request = try f.startResume()
            f.permit(request, scope: .init(accountID: a[0], loginGeneration: a[1], deviceID: a[2],
                                          bindingRevision: a[3], accessRevision: a[4]))
            XCTAssertTrue(f.opens.isEmpty)
            XCTAssertEqual(f.coordinator.phase, .idle)
            f.coordinator.enterForeground()
            XCTAssertEqual(f.requested, [request])
        }
    }

    @MainActor func testStopLogoutRevokeAndOfflineDiscardProofBeforeAndDuringRequest() async throws {
        for reason in [ProductViewForeground.Stop.explicit, .logout, .revoked, .offline] {
            let f = Fixture()
            _ = try f.suspendAfterFrame()
            f.coordinator.stop(reason)
            f.coordinator.enterForeground()
            XCTAssertTrue(f.requested.isEmpty)

            let g = Fixture()
            _ = try g.suspendAfterFrame()
            let request = try g.startResume()
            g.coordinator.stop(reason)
            g.permit(request)
            g.coordinator.enterForeground()
            XCTAssertEqual(g.canceled, [request])
            XCTAssertTrue(g.opens.isEmpty)
            XCTAssertEqual(g.requested, [request])
        }
    }

    @MainActor func testSecondBackgroundBeforeOpenPreservesOnlyUnspentProof() async throws {
        let f = Fixture()
        let old = try f.suspendAfterFrame()
        let first = try f.startResume()
        f.coordinator.enterBackground()
        XCTAssertEqual(f.coordinator.phase, .suspended)
        XCTAssertEqual(f.canceled, [first])
        f.permit(first)
        XCTAssertTrue(f.opens.isEmpty)

        let second = try f.startResume()
        XCTAssertNotEqual(first, second)
        f.permit(first)
        XCTAssertTrue(f.opens.isEmpty)
        f.permit(second)
        XCTAssertEqual(f.opens.map(\.0), [second])
        XCTAssertFalse(f.coordinator.didPresentDecodedFrame(old, sequence: 2))
        let replacement = try XCTUnwrap(f.coordinator.didOpenReadOnly(
            second, stream: f.stream("replacement", proof: "fresh")))
        XCTAssertEqual(f.coordinator.phase, .waitingForFreshFrame)
        XCTAssertTrue(f.coordinator.didPresentDecodedFrame(replacement, sequence: 1))
    }

    @MainActor func testInterruptedRevalidationDoesNotExtendOriginalExpiry() async throws {
        let f = Fixture()
        _ = try f.suspendAfterFrame()
        f.now = f.now.advanced(by: .seconds(89))
        let first = try f.startResume()
        f.coordinator.enterBackground()
        f.now = f.now.advanced(by: .seconds(1))
        f.coordinator.enterForeground()
        XCTAssertEqual(f.requested, [first])
        XCTAssertTrue(f.opens.isEmpty)
        XCTAssertEqual(f.coordinator.phase, .idle)
    }

    @MainActor func testLateOpenIsRetiredAndSecondBackgroundDoesNotQueueRetry() async throws {
        let f = Fixture()
        _ = try f.suspendAfterFrame()
        let request = try f.startResume()
        f.permit(request)
        f.coordinator.enterBackground()
        XCTAssertNil(f.coordinator.didOpenReadOnly(request, stream: f.stream("late")))
        f.coordinator.enterForeground()
        XCTAssertEqual(f.closed.last?.mediaID, "late")
        XCTAssertTrue(f.canceled.contains(request))
        XCTAssertEqual(f.requested, [request])
    }

    @MainActor func testExpiredProofOrUnverifiableAccountIsNotReplayed() async throws {
        let a = Fixture()
        _ = try a.suspendAfterFrame()
        a.now = a.now.advanced(by: .seconds(91))
        a.coordinator.enterForeground()
        XCTAssertTrue(a.requested.isEmpty)

        let b = Fixture()
        _ = try b.suspendAfterFrame()
        let request = try b.startResume()
        b.current = false
        b.permit(request)
        XCTAssertTrue(b.opens.isEmpty)
        b.coordinator.enterForeground()
        XCTAssertEqual(b.requested, [request])
    }

    @MainActor func testReusedMediaAndRepeatedProofAreNotReusable() async throws {
        let a = Fixture()
        _ = try a.suspendAfterFrame()
        let id = try a.startResume()
        a.permit(id)
        XCTAssertNil(a.coordinator.didOpenReadOnly(id, stream: a.stream()))
        XCTAssertEqual(a.coordinator.phase, .idle)

        let b = Fixture()
        _ = try b.suspendAfterFrame()
        let id2 = try b.startResume()
        b.permit(id2)
        let next = try XCTUnwrap(b.coordinator.didOpenReadOnly(id2, stream: b.stream("replacement")))
        XCTAssertTrue(b.coordinator.didPresentDecodedFrame(next, sequence: 1))
        b.coordinator.enterBackground()
        b.coordinator.enterForeground()
        XCTAssertEqual(b.requested, [id2]) // the gateway returned the same proof; no third connection
        XCTAssertEqual(b.coordinator.phase, .idle)
    }

    @MainActor func testUnsuccessfulAttemptOrExpiredFirstFrameNeverTurnsIntoViewing() async throws {
        let f = Fixture()
        _ = try f.suspendAfterFrame()
        let request = try f.startResume()
        f.permit(request)
        let frame = try XCTUnwrap(f.coordinator.didOpenReadOnly(request, stream: f.stream("replacement")))
        f.now = f.now.advanced(by: .seconds(121))
        XCTAssertFalse(f.coordinator.didPresentDecodedFrame(frame, sequence: 1))
        XCTAssertTrue(f.closed.contains(frame))
        f.coordinator.enterForeground()
        XCTAssertEqual(f.requested, [request])
        XCTAssertEqual(f.coordinator.phase, .idle)
    }

    @MainActor func testGatewayTimeoutIsTerminalAndLateDuplicateCannotTearDownCurrentView() async throws {
        let a = Fixture()
        _ = try a.suspendAfterFrame()
        let expired = try a.startResume()
        a.permit(expired)
        a.coordinator.didFail(expired)
        XCTAssertEqual(a.coordinator.phase, .idle)
        XCTAssertNil(a.coordinator.didOpenReadOnly(expired, stream: a.stream("late-after-timeout")))
        XCTAssertEqual(a.closed.last?.mediaID, "late-after-timeout")
        a.coordinator.enterForeground()
        XCTAssertEqual(a.requested, [expired])

        let b = Fixture()
        _ = try b.suspendAfterFrame()
        let accepted = try b.startResume()
        b.permit(accepted)
        let stream = b.stream("replacement", proof: "replacement-proof")
        let next = try XCTUnwrap(b.coordinator.didOpenReadOnly(accepted, stream: stream))
        XCTAssertNil(b.coordinator.didOpenReadOnly(accepted, stream: stream))
        XCTAssertFalse(b.closed.contains(next))
        XCTAssertTrue(b.coordinator.didPresentDecodedFrame(next, sequence: 1))
        b.coordinator.enterBackground()
        _ = try b.startResume()
        XCTAssertEqual(b.requested.count, 2) // different fresh proof, different foreground cycle
    }

    @MainActor func testProofIsOpaqueAndMissingModeCannotQueueGatewayWork() async {
        let f = Fixture()
        let secret = "sensitive-fixture"
        let proof = ProductViewForeground.Proof(bytes: Array(secret.utf8),
                                                expiresAt: f.now.advanced(by: .seconds(30)))
        XCTAssertNotNil(proof)
        XCTAssertFalse(String(describing: proof).contains(secret))
        XCTAssertFalse(String(reflecting: proof).contains(secret))
        XCTAssertEqual(Mirror(reflecting: proof!).children.count, 0)
        let unbound = ProductViewForeground(contract: .productSessionV1)
        unbound.enterForeground()
        XCTAssertNil(unbound.admitExplicitView(f.stream()))
        XCTAssertEqual(unbound.phase, .idle)
    }

}

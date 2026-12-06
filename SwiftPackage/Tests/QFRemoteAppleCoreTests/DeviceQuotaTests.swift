import Foundation
import XCTest
@testable import QFRemoteAppleCore

final class DeviceQuotaTests: XCTestCase {
    private func device(_ id: String, _ platform: DevicePlatform, _ seconds: Double = 1, _ security: DeviceSecurityState = .bound) -> DeviceRecord {
        DeviceRecord(id: id, platform: platform, boundAt: Date(timeIntervalSince1970: seconds), security: security)
    }
    func testAndroidIPhoneAndIPadShareOneFullMobilePool() throws {
        let registry = try DeviceRegistry(devices: [device("a", .android), device("b", .iPhone)])
        XCTAssertEqual(registry.bindingDecision(id: "c", platform: .iPad, tier: .standard), .denied(.poolFull(pool: .mobile, limit: 2, count: 2)))
        XCTAssertEqual(DevicePlatform.android.pool, .mobile)
        XCTAssertEqual(DevicePlatform.iPhone.pool, .mobile)
        XCTAssertEqual(DevicePlatform.iPad.pool, .mobile)
    }
    func testComputerPoolIsIndependentFromFullMobilePool() throws {
        var registry = try DeviceRegistry(devices: [device("a", .android), device("b", .iPad)])
        registry = try registry.addingBinding(id: "pc1", platform: .windows, boundAt: Date(), tier: .standard)
        registry = try registry.addingBinding(id: "pc2", platform: .windows, boundAt: Date(), tier: .standard)
        XCTAssertEqual(registry.bindingDecision(id: "pc3", platform: .windows, tier: .standard), .denied(.poolFull(pool: .computer, limit: 2, count: 2)))
        XCTAssertEqual(registry.devices.count, 4)
    }
    func testProUnlimitedIsAnEnumAndAllowsAnotherDevice() throws {
        let registry = try DeviceRegistry(devices: (0..<10).map { device("synthetic-\($0)", .iPad) })
        XCTAssertEqual(DeviceQuota.limit(for: .pro, pool: .mobile), .unlimited)
        XCTAssertEqual(QuotaLimit.unlimited.machineDescription, "UNLIMITED")
        XCTAssertEqual(registry.bindingDecision(id: "another", platform: .iPhone, tier: .pro), .allowed(.unlimited))
    }
    func testDowngradePausesOverflowAndKeepsRecordsAndPreselection() throws {
        let original = try DeviceRegistry(devices: [device("a", .android, 1), device("b", .iPhone, 2), device("c", .iPad, 3)], retentionOrder: ["c", "a"])
        let next = original.reconciled(for: .standard, isEligible: { _ in true })
        XCTAssertEqual(next.devices.map { $0.id }, original.devices.map { $0.id })
        XCTAssertEqual(next.retentionOrder, ["c", "a"])
        XCTAssertEqual(next.devices.map { $0.access }, [.active, .quotaPaused, .active])
        XCTAssertEqual(original.devices.map { $0.access }, [.active, .active, .active])
    }
    func testProRestorationRevalidatesAndRestoresEligibleDevices() throws {
        let original = try DeviceRegistry(devices: [device("a", .android), device("b", .iPhone), device("c", .iPad)])
        let downgraded = original.reconciled(for: .standard, isEligible: { _ in true })
        var visited = Set<String>()
        let restored = downgraded.reconciled(for: .pro, isEligible: { visited.insert($0.id); return true })
        XCTAssertEqual(visited, Set(["a", "b", "c"]))
        XCTAssertTrue(restored.devices.allSatisfy { $0.access == .active })
        XCTAssertEqual(restored.devices.count, 3)
    }
    func testRevokedFrozenAndUnboundNeverAutomaticallyRevive() throws {
        let original = try DeviceRegistry(devices: [device("r", .android, 1, .revoked), device("f", .iPhone, 2, .frozen), device("u", .iPad, 3, .unbound)])
        var calls = 0
        let next = original.reconciled(for: .pro, isEligible: { _ in calls += 1; return true })
        XCTAssertEqual(calls, 0)
        XCTAssertTrue(next.devices.allSatisfy { $0.access == .blocked })
        XCTAssertEqual(next.devices.map { $0.security }, [.revoked, .frozen, .unbound])
        XCTAssertEqual(next.bindingDecision(id: "r", platform: .android, tier: .pro), .denied(.knownDeviceNeedsExplicitTransition))
    }
    func testFailedRevalidationPausesEvenWithUnlimitedPro() throws {
        let original = try DeviceRegistry(devices: [device("a", .iPhone)])
        let next = original.reconciled(for: .pro, isEligible: { _ in false })
        XCTAssertEqual(next.devices[0].access, .revalidationPaused)
        XCTAssertEqual(next.devices[0].security, .bound)
    }
    func testDefaultOrderIsDeterministicAndComputerLimitIsAlsoTwo() throws {
        let original = try DeviceRegistry(devices: [device("c", .windows, 3), device("b", .windows, 1), device("a", .windows, 1)])
        let next = original.reconciled(for: .standard, isEligible: { _ in true })
        XCTAssertEqual(next.devices.map { $0.id }, ["c", "b", "a"])
        XCTAssertEqual(next.devices.map { $0.access }, [.quotaPaused, .active, .active])
    }
    func testNoMembershipPausesBoundDevicesWithoutDeletingThem() throws {
        let original = try DeviceRegistry(devices: [device("a", .windows)])
        let next = original.reconciled(for: .none, isEligible: { _ in true })
        XCTAssertEqual(next.devices.count, 1)
        XCTAssertEqual(next.devices[0].access, .membershipPaused)
        XCTAssertEqual(next.bindingDecision(id: "b", platform: .iPhone, tier: .none), .denied(.membershipRequired))
    }
    func testAmbiguousBlockedHistoryNeedsAuthoritativeCountingPolicy() throws {
        let original = try DeviceRegistry(devices: [device("r", .android, 1, .revoked)])
        XCTAssertEqual(original.bindingDecision(id: "b", platform: .iPhone, tier: .standard), .denied(.authoritativeCountingPolicyRequired))
        XCTAssertEqual(original.bindingDecision(id: "b", platform: .iPhone, tier: .standard, countableBindingIDs: Set<String>()), .allowed(.limited(2)))
    }
    func testInvalidIdentitiesAndPreselectionAreRejected() {
        XCTAssertThrowsError(try DeviceRegistry(devices: [device("a", .android), device("a", .iPhone)]))
        XCTAssertThrowsError(try DeviceRegistry(devices: [device("", .android)]))
        XCTAssertThrowsError(try DeviceRegistry(devices: [], retentionOrder: ["not-present"]))
    }
}

import XCTest
import QFRemoteAppleCore
import AppleClientServices

@MainActor private final class MemoryVault: CredentialVault {
    var saved: ShortCredential?
    var failRead = false
    var failClear = false
    func read() throws -> ShortCredential? {
        if failRead { throw ClientServiceError.secureStorageUnavailable }
        return saved
    }
    func store(_ credential: ShortCredential) throws { saved = credential }
    func clear() throws {
        if failClear { throw ClientServiceError.secureStorageUnavailable }
        saved = nil
    }
}

@MainActor private final class AccountFixture: NativeAccountAPI {
    var isConfigured: Bool { true }
    let token: ShortCredential
    let account: VerifiedAccount
    private(set) var revoked = 0
    init(token: ShortCredential, account: VerifiedAccount) { self.token = token; self.account = account }
    func authenticate(username: String, password: String) async throws -> (ShortCredential, VerifiedAccount) { (token, account) }
    func refresh(_ credential: ShortCredential) async throws -> VerifiedAccount { account }
    func revoke(_ credential: ShortCredential) async throws { revoked += 1 }
}

final class AccountCoordinatorTests: XCTestCase {
    @MainActor
    func testFixtureSignInAndSignOutClearOnlyShortCredential() async throws {
        let now = Date(timeIntervalSince1970: 950)
        let account = VerifiedAccount(session: try .signedIn(accountID: "local-fixture", expiresAt: now.addingTimeInterval(60)),
                                      membership: Membership(), registry: try DeviceRegistry(), serverDeviceID: "fixture-device",
                                      eligibleDeviceIDs: [], signing: SigningLifecycle(verifiedExpiresAt: nil))
        let api = AccountFixture(token: ShortCredential(bearer: "fixture-not-real", expiresAt: now.addingTimeInterval(60),
                                                        deviceID: "fixture-device"), account: account)
        let vault = MemoryVault()
        let coordinator = AccountCoordinator(api: api, vault: vault)
        try await coordinator.signIn(username: "local-fixture", password: "fixture-only", now: { now })
        XCTAssertNotNil(coordinator.account)
        XCTAssertEqual(vault.saved?.deviceID, "fixture-device")
        try await coordinator.signOut()
        XCTAssertNil(coordinator.account)
        XCTAssertNil(vault.saved)
        XCTAssertEqual(api.revoked, 1)
    }

    @MainActor
    func testMismatchedOrLongCredentialsAreNotPersisted() async throws {
        let now = Date(timeIntervalSince1970: 950)
        let account = VerifiedAccount(session: try .signedIn(accountID: "fixture", expiresAt: now.addingTimeInterval(300)),
                                      membership: Membership(), registry: try DeviceRegistry(), serverDeviceID: "fixture",
                                      eligibleDeviceIDs: [], signing: SigningLifecycle(verifiedExpiresAt: nil))
        let samples = [
            ShortCredential(bearer: "fixture", expiresAt: now.addingTimeInterval(300), deviceID: "wrong-device"),
            ShortCredential(bearer: "fixture", expiresAt: now.addingTimeInterval(7200), deviceID: "fixture")
        ]
        for sample in samples {
            let vault = MemoryVault()
            let coordinator = AccountCoordinator(api: AccountFixture(token: sample, account: account), vault: vault)
            do {
                try await coordinator.signIn(username: "fixture", password: "fixture-only", now: { now })
                XCTFail("Invalid fixture unexpectedly accepted")
            } catch {
                XCTAssertEqual(error as? ClientServiceError, .invalidResponse)
                XCTAssertNil(vault.saved)
                XCTAssertNil(coordinator.account)
            }
        }
    }
    @MainActor
    func testVaultReadFailureClearsPreviouslyVerifiedAccount() async throws {
        let now = Date(timeIntervalSince1970: 200)
        let verified = VerifiedAccount(session: try .signedIn(accountID: "fixture", expiresAt: now.addingTimeInterval(180)),
                                       membership: Membership(), registry: try DeviceRegistry(), serverDeviceID: "fixture-device",
                                       eligibleDeviceIDs: [], signing: SigningLifecycle(verifiedExpiresAt: nil))
        let short = ShortCredential(bearer: "fixture-only", expiresAt: now.addingTimeInterval(180), deviceID: "fixture-device")
        let vault = MemoryVault()
        let coordinator = AccountCoordinator(api: AccountFixture(token: short, account: verified), vault: vault)
        try await coordinator.signIn(username: "fixture", password: "fixture", now: { now })
        XCTAssertNotNil(coordinator.account)
        vault.failRead = true
        do {
            try await coordinator.revalidate(now: { now })
            XCTFail("Expected the fixture vault read failure")
        } catch {
            XCTAssertEqual(error as? ClientServiceError, .secureStorageUnavailable)
            XCTAssertNil(coordinator.account)
        }
    }

    @MainActor
    func testDeleteFailureDoesNotSuppressBackendRevocation() async throws {
        let now = Date(timeIntervalSince1970: 200)
        let verified = VerifiedAccount(session: try .signedIn(accountID: "fixture", expiresAt: now.addingTimeInterval(180)),
                                       membership: Membership(), registry: try DeviceRegistry(), serverDeviceID: "fixture-device",
                                       eligibleDeviceIDs: [], signing: SigningLifecycle(verifiedExpiresAt: nil))
        let short = ShortCredential(bearer: "fixture-only", expiresAt: now.addingTimeInterval(180), deviceID: "fixture-device")
        let vault = MemoryVault()
        let api = AccountFixture(token: short, account: verified)
        let coordinator = AccountCoordinator(api: api, vault: vault)
        try await coordinator.signIn(username: "fixture", password: "fixture", now: { now })
        vault.failClear = true
        do {
            try await coordinator.signOut()
            XCTFail("Expected the fixture vault delete failure")
        } catch {
            XCTAssertEqual(error as? ClientServiceError, .secureStorageUnavailable)
            XCTAssertNil(coordinator.account)
            XCTAssertEqual(api.revoked, 1)
        }
    }

}

extension AccountCoordinatorTests {
    @MainActor
    func testWithoutNativeAuthorityDoesNotRestoreAnOldLocalCredential() async throws {
        let vault = MemoryVault()
        vault.saved = ShortCredential(bearer: "fixture-only", expiresAt: Date().addingTimeInterval(75),
                                      deviceID: "old-fixture-device")
        // A blocked storage read would produce a different error if revalidation consulted the vault.
        vault.failRead = true
        let coordinator = AccountCoordinator(api: UnconfiguredNativeAccountAPI(), vault: vault)
        XCTAssertFalse(coordinator.canAuthenticate)
        do {
            try await coordinator.revalidate()
            XCTFail("unconfigured entry must not restore a session")
        } catch {
            XCTAssertEqual(error as? ClientServiceError, .unavailable)
        }
        do {
            try await coordinator.signIn(username: "fixture", password: "fixture-only")
            XCTFail("unconfigured entry must not accept a password")
        } catch {
            XCTAssertEqual(error as? ClientServiceError, .unavailable)
        }
        XCTAssertNil(coordinator.account)
        XCTAssertEqual(vault.saved?.deviceID, "old-fixture-device")
    }
}

import XCTest
import QFRemoteAppleCore
import AppleClientServices

@MainActor private final class MemoryVault: CredentialVault {
    var saved: ShortCredential?
    func read() throws -> ShortCredential? { saved }
    func store(_ credential: ShortCredential) throws { saved = credential }
    func clear() throws { saved = nil }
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
}

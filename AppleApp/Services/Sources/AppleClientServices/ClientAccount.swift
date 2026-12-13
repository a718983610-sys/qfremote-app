import Foundation
import QFRemoteAppleCore

public struct VerifiedAccount {
    public let session: AccountSession
    public let membership: Membership
    public let registry: DeviceRegistry
    public let serverDeviceID: String
    public let eligibleDeviceIDs: Set<String>
    public let signing: SigningLifecycle
    /// Last server report, never a source of device identity or authorization.
    public let slotUsage: DeviceSlotUsage?

    public init(session: AccountSession, membership: Membership, registry: DeviceRegistry,
                serverDeviceID: String, eligibleDeviceIDs: Set<String>, signing: SigningLifecycle,
                slotUsage: DeviceSlotUsage? = nil) {
        self.session = session
        self.membership = membership
        self.registry = registry
        self.serverDeviceID = serverDeviceID
        self.eligibleDeviceIDs = eligibleDeviceIDs
        self.signing = signing
        self.slotUsage = slotUsage
    }

    public func effectiveTier(at time: Date) -> MembershipTier {
        guard case .authenticated = session.evaluated(at: time) else { return .none }
        return membership.effectiveTier(at: time)
    }

    public func quota(pool: DevicePool, at now: Date) -> QuotaLimit {
        guard case .authenticated = session.evaluated(at: now) else { return .limited(0) }
        return DeviceQuota.limit(for: membership.effectiveTier(at: now), pool: pool)
    }

    public func reconciledDevices(at now: Date) -> DeviceRegistry {
        let tier: MembershipTier
        if case .authenticated = session.evaluated(at: now) { tier = membership.effectiveTier(at: now) }
        else { tier = .none }
        return registry.reconciled(for: tier) { eligibleDeviceIDs.contains($0.id) }
    }

    public func canSelectRemoteTarget(_ id: String, at now: Date) -> Bool {
        guard case .authenticated = session.evaluated(at: now) else { return false }
        return reconciledDevices(at: now).devices.contains { $0.id == id && $0.security == .bound && $0.access == .active }
    }
}

/// Read-only projection of buildStatusView.slots. A missing pool is unknown, not zero.
/// The registry can be empty even when slots are occupied; never infer a device or
/// free capacity from either count, including after a Pro downgrade.
public struct DeviceSlotUsage {
    public let computer: Int?
    public let mobile: Int?
    public let recordedAt: Date
    public let validUntil: Date

    private struct Report: Decodable {
        let slots: Counts
        struct Counts: Decodable {
            let computer, mobile: Int?
            private enum Field: CodingKey { case pcUsed, mobileUsed, pc, mobile }

            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: Field.self)
                func used(_ key: Field, legacy: Field) -> Int? {
                    let source = fields.contains(key) ? key : legacy
                    guard let n = try? fields.decode(Int.self, forKey: source),
                          n >= 0, n <= 9_007_199_254_740_991 else { return nil }
                    if fields.contains(key), fields.contains(legacy),
                       (try? fields.decode(Int.self, forKey: legacy)) != n { return nil }
                    return n
                }
                computer = used(.pcUsed, legacy: .pc)
                mobile = used(.mobileUsed, legacy: .mobile)
            }
        }
    }

    init?(data: Data, now: Date, session: AccountSession, membership: Membership) {
        guard case let .authenticated(_, expiry) = session.evaluated(at: now),
              let counts = try? JSONDecoder().decode(Report.self, from: data).slots,
              counts.computer != nil || counts.mobile != nil else { return nil }
        let validity: EntitlementValidity
        switch membership.effectiveTier(at: now) {
        case .pro: validity = membership.pro.validity
        case .standard: validity = membership.standard.validity
        case .none: return nil
        }
        computer = counts.computer
        mobile = counts.mobile
        recordedAt = now
        if case let .until(end) = validity { validUntil = min(end, expiry) }
        else { validUntil = expiry }
    }

    public func isCurrent(at now: Date) -> Bool { now >= recordedAt && now < validUntil }
}

public struct ShortCredential: Codable {
    public let bearer: String
    public let expiresAt: Date
    public let deviceID: String

    public init(bearer: String, expiresAt: Date, deviceID: String) {
        self.bearer = bearer; self.expiresAt = expiresAt; self.deviceID = deviceID
    }

    public func isUsable(at now: Date) -> Bool {
        !bearer.isEmpty && !deviceID.isEmpty && expiresAt > now && expiresAt.timeIntervalSince(now) <= 3600
    }
}

public enum ClientServiceError: Error, Equatable {
    case unavailable, invalidResponse, staleRequest, secureStorageUnavailable
}

/// Service DTO boundary only. Web cookie sessions are not interpreted as native authorization.
@MainActor public protocol NativeAccountAPI {
    var isConfigured: Bool { get }
    func authenticate(username: String, password: String) async throws -> (ShortCredential, VerifiedAccount)
    func refresh(_ credential: ShortCredential) async throws -> VerifiedAccount
    func revoke(_ credential: ShortCredential) async throws
}

/// No native authorization contract is enabled by default.
public struct UnconfiguredNativeAccountAPI: NativeAccountAPI {
    public var isConfigured: Bool { false }
    public nonisolated init() {}
    public func authenticate(username: String, password: String) async throws -> (ShortCredential, VerifiedAccount) { throw ClientServiceError.unavailable }
    public func refresh(_ credential: ShortCredential) async throws -> VerifiedAccount { throw ClientServiceError.unavailable }
    public func revoke(_ credential: ShortCredential) async throws { throw ClientServiceError.unavailable }
}

@MainActor public protocol CredentialVault {
    func read() throws -> ShortCredential?
    func store(_ credential: ShortCredential) throws
    func clear() throws
}

@MainActor public final class AccountCoordinator {
    private let api: any NativeAccountAPI
    private let vault: any CredentialVault
    private var generation = UUID()
    /// Opaque local identity. Revalidating or signing back in invalidates pending UI work,
    /// even for the same account and deadline. Never use a credential as a SwiftUI identity.
    public var sessionGeneration: UUID { generation }
    private var credential: ShortCredential?
    public private(set) var account: VerifiedAccount?
    public var canAuthenticate: Bool { api.isConfigured }
    /// 当前会话凭据（仅供同进程真服务调用携带 Cookie；不落日志）。
    public func currentCredential() -> ShortCredential? { credential }

    public init(api: any NativeAccountAPI, vault: any CredentialVault) {
        self.api = api; self.vault = vault
    }

    public func signIn(username: String, password: String, now: @MainActor () -> Date = { Date() }) async throws {
        guard api.isConfigured else { throw ClientServiceError.unavailable }
        // Latest action wins. Never restore a late response after logout or a new sign-in.
        generation = UUID()
        let ticket = generation
        account = nil
        credential = nil
        try vault.clear()
        let (newCredential, verified) = try await api.authenticate(username: username, password: password)
        guard generation == ticket else { throw ClientServiceError.staleRequest }
        guard valid(verified, using: newCredential, at: now()) else { throw ClientServiceError.invalidResponse }
        try vault.store(newCredential)
        credential = newCredential
        account = verified
    }

    public func revalidate(now: @MainActor () -> Date = { Date() }) async throws {
        guard api.isConfigured else { throw ClientServiceError.unavailable }
        // Invalidate old authorization before touching storage or awaiting I/O.
        generation = UUID()
        let ticket = generation
        account = nil
        credential = nil
        let previous = try vault.read()
        guard let previous, previous.isUsable(at: now()) else {
            credential = nil
            try vault.clear()
            return
        }
        let verified = try await api.refresh(previous)
        guard generation == ticket else { throw ClientServiceError.staleRequest }
        guard valid(verified, using: previous, at: now()) else {
            credential = nil
            try vault.clear()
            throw ClientServiceError.invalidResponse
        }
        credential = previous
        account = verified
    }

    public func signOut() async throws {
        generation = UUID()
        let held = credential
        credential = nil
        account = nil
        let previous = held ?? (try? vault.read())
        var storageError: Error?
        do { try vault.clear() }
        catch { storageError = error }
        // The service revoke is a distinct best effort; keychain delete failure must not suppress it.
        if let previous, api.isConfigured { try await api.revoke(previous) }
        if let storageError { throw storageError }
    }

    private func valid(_ candidate: VerifiedAccount, using token: ShortCredential, at now: Date) -> Bool {
        guard case let .authenticated(_, expiry) = candidate.session.evaluated(at: now),
              expiry <= token.expiresAt else { return false }
        return token.isUsable(at: now) && candidate.serverDeviceID == token.deviceID
    }
}

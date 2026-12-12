import Foundation

public enum DevicePool: String, CaseIterable, Hashable { case computer, mobile }
public enum DevicePlatform: String, CaseIterable {
    case windows, android, iPhone, iPad
    public var pool: DevicePool {
        switch self { case .windows: return .computer; case .android, .iPhone, .iPad: return .mobile }
    }
}
public enum QuotaLimit: Equatable {
    case limited(Int)
    case unlimited // Explicit UNLIMITED semantic, never encoded as a large integer.
    public var machineDescription: String {
        switch self { case let .limited(n): return "LIMITED(\(n))"; case .unlimited: return "UNLIMITED" }
    }
}
public struct DeviceQuota {
    public static func limit(for tier: MembershipTier, pool: DevicePool) -> QuotaLimit {
        switch tier { case .pro: return .unlimited; case .standard: return .limited(2); case .none: return .limited(0) }
    }
}
public enum DeviceSecurityState: Equatable { case bound, revoked, frozen, unbound }
public enum DeviceAccessState: Equatable { case active, quotaPaused, membershipPaused, revalidationPaused, blocked }
public struct DeviceRecord: Equatable {
    /// Server-assigned identity supplied by the caller; never derived from certificates/IP/model name.
    public let id: String
    public let platform: DevicePlatform
    public let boundAt: Date
    public var security: DeviceSecurityState
    public var access: DeviceAccessState
    public init(id: String, platform: DevicePlatform, boundAt: Date, security: DeviceSecurityState = .bound, access: DeviceAccessState = .active) {
        self.id = id; self.platform = platform; self.boundAt = boundAt; self.security = security; self.access = access
    }
}
public enum BindingDenial: Equatable {
    case invalidIdentity, knownDeviceNeedsExplicitTransition, membershipRequired
    case poolFull(pool: DevicePool, limit: Int, count: Int)
    case authoritativeCountingPolicyRequired, invalidAuthoritativeCount
}
public enum BindingDecision: Equatable { case allowed(QuotaLimit), denied(BindingDenial) }
public enum DeviceModelError: Error, Equatable {
    case duplicateIdentity, invalidIdentity, invalidRetentionOrder
    case bindingDenied(BindingDenial)
}

public struct DeviceRegistry: Equatable {
    public private(set) var devices: [DeviceRecord]
    /// Explicit preselection is retained even while Pro is unlimited or a record is blocked.
    public let retentionOrder: [String]
    public init(devices: [DeviceRecord] = [], retentionOrder: [String] = []) throws {
        guard devices.allSatisfy({ !$0.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { throw DeviceModelError.invalidIdentity }
        guard Set(devices.map { $0.id }).count == devices.count else { throw DeviceModelError.duplicateIdentity }
        guard Set(retentionOrder).count == retentionOrder.count && Set(retentionOrder).isSubset(of: Set(devices.map { $0.id })) else { throw DeviceModelError.invalidRetentionOrder }
        self.devices = devices; self.retentionOrder = retentionOrder
    }

    /// A quota-only decision, not identity authorization. The host must authorize the actual bind.
    /// Blocked-history occupancy rules are unspecified; require explicit authoritative count IDs.
    public func bindingDecision(id: String, platform: DevicePlatform, tier: MembershipTier, countableBindingIDs: Set<String>? = nil) -> BindingDecision {
        guard !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .denied(.invalidIdentity) }
        guard !devices.contains(where: { $0.id == id }) else { return .denied(.knownDeviceNeedsExplicitTransition) }
        guard tier != .none else { return .denied(.membershipRequired) }
        let limit = DeviceQuota.limit(for: tier, pool: platform.pool)
        if limit == .unlimited { return .allowed(.unlimited) }
        let counted: [DeviceRecord]
        if let ids = countableBindingIDs {
            guard ids.isSubset(of: Set(devices.map { $0.id })), !devices.contains(where: { ids.contains($0.id) && $0.security == .unbound }) else { return .denied(.invalidAuthoritativeCount) }
            counted = devices.filter { ids.contains($0.id) }
        } else {
            let hasAmbiguity = devices.contains { $0.platform.pool == platform.pool && ($0.security == .frozen || $0.security == .revoked) }
            guard !hasAmbiguity else { return .denied(.authoritativeCountingPolicyRequired) }
            counted = devices.filter { $0.security == .bound }
        }
        let count = counted.filter { $0.platform.pool == platform.pool }.count
        if case let .limited(maximum) = limit, count >= maximum { return .denied(.poolFull(pool: platform.pool, limit: maximum, count: count)) }
        return .allowed(limit)
    }

    public func addingBinding(id: String, platform: DevicePlatform, boundAt: Date, tier: MembershipTier, countableBindingIDs: Set<String>? = nil) throws -> DeviceRegistry {
        switch bindingDecision(id: id, platform: platform, tier: tier, countableBindingIDs: countableBindingIDs) {
        case .allowed(_):
            var copy = self
            copy.devices.append(DeviceRecord(id: id, platform: platform, boundAt: boundAt))
            return copy
        case let .denied(reason): throw DeviceModelError.bindingDenied(reason)
        }
    }

    /// Revalidates before restoring access. Never changes security state or deletes a device.
    public func reconciled(for tier: MembershipTier, isEligible: (DeviceRecord) -> Bool) -> DeviceRegistry {
        let eligible = devices.filter { $0.security == .bound && isEligible($0) }
        let ordered = eligible.sorted { a, b in
            let lhs = retentionOrder.firstIndex(of: a.id), rhs = retentionOrder.firstIndex(of: b.id)
            switch (lhs, rhs) {
            case let (.some(x), .some(y)) where x != y: return x < y
            case (.some(_), .none): return true
            case (.none, .some(_)): return false
            default: return a.boundAt == b.boundAt ? a.id < b.id : a.boundAt < b.boundAt
            }
        }
        var retained = Set<String>(), used: [DevicePool: Int] = [.computer: 0, .mobile: 0]
        for device in ordered {
            switch DeviceQuota.limit(for: tier, pool: device.platform.pool) {
            case .unlimited: retained.insert(device.id)
            case let .limited(maximum):
                let count = used[device.platform.pool, default: 0]
                if count < maximum { retained.insert(device.id); used[device.platform.pool] = count + 1 }
            }
        }
        let eligibleIDs = Set(eligible.map { $0.id })
        var copy = self
        copy.devices = devices.map { device in
            var next = device
            if device.security != .bound { next.access = .blocked }
            else if !eligibleIDs.contains(device.id) { next.access = .revalidationPaused }
            else if tier == .none { next.access = .membershipPaused }
            else { next.access = retained.contains(device.id) ? .active : .quotaPaused }
            return next
        }
        return copy
    }
}

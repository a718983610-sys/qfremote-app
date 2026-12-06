import Foundation

public enum MembershipTier: Equatable { case none, standard, pro }
public enum EntitlementSource: Equatable { case paid, points, activity, administrator, unknown }
public enum EntitlementValidity: Equatable {
    case absent
    case until(Date)
    case permanent

    public func isActive(at now: Date) -> Bool {
        switch self {
        case .absent: return false
        case let .until(expiry): return expiry > now
        case .permanent: return true
        }
    }
}

public struct MembershipLedger: Equatable {
    public var validity: EntitlementValidity
    public var source: EntitlementSource
    public init(validity: EntitlementValidity = .absent, source: EntitlementSource = .unknown) {
        self.validity = validity; self.source = source
    }
}

/// Exact monetary amounts use integer fen, not floating-point display prices.
public enum StandardPlan: CaseIterable, Equatable {
    case oneDay, sevenDays, thirtyDays, permanent
    public var priceFen: Int {
        switch self { case .oneDay: return 200; case .sevenDays: return 600; case .thirtyDays: return 990; case .permanent: return 1800 }
    }
    public var durationDays: Int? {
        switch self { case .oneDay: return 1; case .sevenDays: return 7; case .thirtyDays: return 30; case .permanent: return nil }
    }
}
public enum ProPlan: CaseIterable, Equatable {
    case oneDay, sevenDays, thirtyDays // No permanent Pro sale SKU.
    public var priceFen: Int {
        switch self { case .oneDay: return 200; case .sevenDays: return 600; case .thirtyDays: return 1800 }
    }
    public var durationDays: Int {
        switch self { case .oneDay: return 1; case .sevenDays: return 7; case .thirtyDays: return 30 }
    }
}
public enum MembershipModelError: Error, Equatable {
    case insufficientPoints
    case activeProRequiresAuthoritativeQueuePolicy
}

/// P31 §W2: two independent validity ledgers; both elapsed wall-clock periods remain independent.
/// This is a value model, NOT an order/redemption service or a second entitlement authority.
public struct Membership: Equatable {
    public var standard: MembershipLedger
    public var pro: MembershipLedger
    public var points: Int
    public static let sevenDayProPoints = 2000

    public init(standard: MembershipLedger = MembershipLedger(), pro: MembershipLedger = MembershipLedger(), points: Int = 0) {
        precondition(points >= 0, "A trusted points balance must be nonnegative")
        self.standard = standard; self.pro = pro; self.points = points
    }
    public func effectiveTier(at now: Date) -> MembershipTier {
        if pro.validity.isActive(at: now) { return .pro }
        if standard.validity.isActive(at: now) { return .standard }
        return .none
    }

    /// P31 supplied dual-balance definition: the NEW Pro period starts at redemption time.
    /// Never resets, consumes, extends or clears the independent standard ledger.
    /// Caller must obtain actual transaction/renewal authorization; this function authorizes nothing.
    public func replacingProPeriod(_ plan: ProPlan, redeemedAt instant: Date) -> Membership {
        var copy = self
        copy.pro = MembershipLedger(validity: .until(instant.addingTimeInterval(Double(plan.durationDays) * 86400)), source: .paid)
        return copy
    }

    /// Immediate arithmetic is modeled only with no current active Pro.
    /// Existing-Pro queue/renewal contract was not supplied: reject without subtracting points.
    public func redeemingPointsForSevenDayPro(at instant: Date) throws -> Membership {
        guard points >= Self.sevenDayProPoints else { throw MembershipModelError.insufficientPoints }
        guard !pro.validity.isActive(at: instant) else { throw MembershipModelError.activeProRequiresAuthoritativeQueuePolicy }
        var copy = self
        copy.points -= Self.sevenDayProPoints
        copy.pro = MembershipLedger(validity: .until(instant.addingTimeInterval(7 * 86400)), source: .points)
        return copy
    }
}

import Foundation
import QFRemoteAppleCore

public enum ActivityKind: String, CaseIterable {
    case standardInvitation, founder
}

/// Close early on unknown status. The immutable calendar boundary is evaluated at
/// China Standard Time (same project date ledger); authoritative service status is also required.
public enum ActivityAvailability: Equatable {
    case open, notVerified, ended

    /// Shared by the service guard and the visible entrance's one-shot expiry.
    public static var endExclusive: Date? {
        var calendar = Calendar(identifier: .gregorian)
        guard let zone = TimeZone(secondsFromGMT: 8 * 3600) else { return nil }
        calendar.timeZone = zone
        // January 1 is inclusive in Beijing; close only at the start of January 2.
        return calendar.date(from: DateComponents(year: 2030, month: 1, day: 2))
    }

    public static func evaluate(now: Date, serverOpen: Bool?) -> Self {
        guard let deadline = endExclusive else { return .notVerified }
        guard now < deadline else { return .ended }
        if serverOpen == true { return .open }
        return .notVerified
    }
}

public struct PointsRedemptionIntent {
    public let points: Int = Membership.sevenDayProPoints
    public let days: Int = 7
    public let requestID: UUID
    public init(requestID: UUID) { self.requestID = requestID }
}

/// A server must authorize and atomically de-duplicate requests; client does not award points.
@MainActor public protocol VerifiedMembershipService {
    func availability(of activity: ActivityKind) async throws -> Bool
    func redeem(_ intent: PointsRedemptionIntent) async throws -> Membership
}

public extension VerifiedAccount {
    /// nil 表示会话不再可核验；不能把它显示成“无有效权益”或零名额。
    func displayedMembership(at now: Date) -> MembershipTier? {
        guard case .authenticated = session.evaluated(at: now) else { return nil }
        return effectiveTier(at: now)
    }

    /// 只为当前可见快照安排本地重绘，不轮询、不续期、不继承上次权限。
    func membershipReviewDates(from now: Date) -> [Date] {
        guard case let .authenticated(_, end) = session.evaluated(at: now) else { return [now] }
        let ledgers = [membership.standard, membership.pro]
        let changes = ledgers.compactMap { ledger -> Date? in
            guard case let .until(date) = ledger.validity, date > now, date < end else { return nil }
            return date
        }
        return [now] + Set(changes).sorted() + [end]
    }
}

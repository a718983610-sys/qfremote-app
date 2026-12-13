import Foundation
import QFRemoteAppleCore

public enum ActivityKind: String, CaseIterable {
    case standardInvitation, founder
}

/// Close early on unknown status. The immutable calendar boundary is evaluated at
/// China Standard Time (same project date ledger); authoritative service status is also required.
public enum ActivityAvailability: Equatable {
    case open, notVerified, ended

    public static func evaluate(now: Date, serverOpen: Bool?) -> Self {
        var calendar = Calendar(identifier: .gregorian)
        guard let zone = TimeZone(secondsFromGMT: 8 * 3600) else { return .notVerified }
        calendar.timeZone = zone
        // January 1 is inclusive in Beijing; close only at the start of January 2.
        guard let deadline = calendar.date(from: DateComponents(year: 2030, month: 1, day: 2)) else { return .notVerified }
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

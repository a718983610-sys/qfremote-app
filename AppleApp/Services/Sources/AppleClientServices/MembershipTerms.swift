import Foundation
import QFRemoteAppleCore

/// A read-only view of the two ledgers, not another entitlement decision.
public struct MembershipTerms {
    public enum Term: Equatable {
        case until(Date), unconfirmed, elapsed, absent

        public var description: String {
            switch self {
            case let .until(end): return "到期时间：" + end.formatted(date: .abbreviated, time: .standard)
            case .unconfirmed: return "到期时间未确认"
            case .elapsed: return "上次核验的期限已过，请重新核对"
            case .absent: return "本次未查到有效期限"
            }
        }
    }

    public let standard: Term
    public let pro: Term
    public let updates: [Date]

    public init?(account: VerifiedAccount, at now: Date) {
        guard case let .authenticated(user, end) = account.session.evaluated(at: now),
              !user.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              end.timeIntervalSinceReferenceDate.isFinite, end > now else { return nil }

        func term(_ validity: EntitlementValidity, isPro: Bool) -> Term {
            switch validity {
            case .absent: return .absent
            case .permanent: return .unconfirmed // No date to display; never infer a purchase.
            case let .until(date):
                // mapMe also uses the session deadline as a local cap for undated Pro.
                // Even a coinciding real expiry is indistinguishable from that cap.
                guard date.timeIntervalSinceReferenceDate.isFinite,
                      date > .distantPast, date < .distantFuture,
                      !(isPro && date == end) else { return .unconfirmed }
                return date > now ? .until(date) : .elapsed
            }
        }

        standard = term(account.membership.standard.validity, isPro: false)
        pro = term(account.membership.pro.validity, isPro: true)
        var dates: Set<Date> = [now, end]
        for value in [standard, pro] {
            if case let .until(date) = value, date < end { dates.insert(date) }
        }
        updates = dates.sorted()
    }
}

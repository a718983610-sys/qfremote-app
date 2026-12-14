import Foundation
import QFRemoteAppleCore

/// Local presentation only. Never refreshes, changes or prolongs a session.
public struct SignInNotice {
    public enum Phase: Equatable {
        case current, expired, invalidated, unconfirmed

        public var title: String {
            switch self {
            case .current: return "本机已登录"
            case .expired: return "登录已过期"
            case .invalidated: return "本次登录已失效"
            case .unconfirmed: return "登录状态未确认"
            }
        }

        public var guidance: String {
            switch self {
            case .current: return "如需切换账号，请先退出登录。"
            case .expired: return "请先点「退出登录」，再重新登录。登录过期不代表会员到期。"
            case .invalidated, .unconfirmed: return "请先点「退出登录」，再重新登录。仍无法登录时可联系官网客服。"
            }
        }

        public var symbol: String {
            switch self {
            case .current: return "person.crop.circle"
            case .expired: return "clock"
            case .invalidated: return "exclamationmark.circle"
            case .unconfirmed: return "questionmark.circle"
            }
        }
    }

    public let phase: Phase
    public let redrawDates: [Date]

    public init(session: AccountSession, at now: Date) {
        switch session.evaluated(at: now) {
        case let .authenticated(id, expiry) where !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && expiry.timeIntervalSinceReferenceDate.isFinite && expiry > now:
            phase = .current
            redrawDates = [now, expiry]
            return
        case .invalidated(_, .expired, _): phase = .expired
        case .invalidated(_, .revoked, _): phase = .invalidated
        default: phase = .unconfirmed
        }
        redrawDates = [now]
    }
}

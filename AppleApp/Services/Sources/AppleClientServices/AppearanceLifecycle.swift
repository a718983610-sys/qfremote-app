import Foundation
import QFRemoteAppleCore

/// An in-memory display snapshot, never an entitlement or a persisted account preference.
/// A refresh clears the published account while awaiting I/O. That is not a logout.
public struct AppearanceReview: Equatable {
    public let checking: Bool
    public let tier: MembershipTier
    public let proDeadline: Date?
    fileprivate let owner: String?

    public init(account: VerifiedAccount?, checking: Bool, at now: Date) {
        self.checking = checking
        owner = checking ? nil : account?.session.accountID
        guard !checking, let account,
              case let .authenticated(_, end) = account.session.evaluated(at: now) else {
            tier = .none
            proDeadline = nil
            return
        }
        tier = account.effectiveTier(at: now)
        switch account.membership.pro.validity {
        case .until(let expiry) where tier == .pro: proDeadline = min(expiry, end)
        case .permanent where tier == .pro: proDeadline = end
        default: proDeadline = nil
        }
    }

    /// No polling. Expiry of ordinary membership alone does not change this palette.
    public func redrawDates(from now: Date) -> [Date] {
        guard let proDeadline, proDeadline > now else { return [now] }
        return [now, proDeadline]
    }

    fileprivate func sameIconRequest(as other: Self) -> Bool {
        owner == other.owner && (tier == .pro) == (other.tier == .pro)
    }
}

public struct AppearanceLifecycle {
    public enum Feedback: Equatable {
        case idle, checking, changing, unavailable, retry

        public var message: String? {
            switch self {
            case .idle: return nil
            case .checking: return "正在核对账号，稍后可以调整外观。"
            case .changing: return "正在等待系统确认 App 图标。"
            case .unavailable: return "当前系统不支持更换 App 图标。会员权益不受影响。"
            case .retry: return "系统未确认更换 App 图标。会员权益不受影响。"
            }
        }
    }

    private var settled: AppearanceReview?
    private var inFlight: AppearanceReview?
    private var failed: AppearanceReview?
    public private(set) var requestID: UUID?
    public private(set) var feedback: Feedback = .idle
    public init() {}

    /// Used at render time too, before onChange can reconcile the backing selection.
    public func visible(_ choices: LocalAppearanceSettings, for review: AppearanceReview,
                        at now: Date) -> LocalAppearanceSettings {
        guard !review.checking, settled?.owner == review.owner else { return LocalAppearanceSettings() }
        var copy = choices
        // A renewal received after the old deadline must not silently reselect gold.
        let expired = settled?.proDeadline.map { $0 <= now } ?? false
        copy.reconcile(tier: expired ? .none : review.tier, accountChanged: false)
        return copy
    }

    /// Returns an action only for a new system request. Do not issue a second one
    /// before the callback or its deadline, including during an account switch.
    public mutating func reconcile(_ review: AppearanceReview, at now: Date,
                                   choices: inout LocalAppearanceSettings, active: Bool,
                                   supported: Bool, current: String?, retry: Bool = false)
        -> AppearancePolicy.IconAction? {
        guard !review.checking else {
            feedback = .checking
            return nil
        }
        choices = visible(choices, for: review, at: now)
        settled = review
        guard inFlight == nil else {
            feedback = .changing
            return nil
        }
        if failed?.sameIconRequest(as: review) != true || (retry && active) { failed = nil }
        let action = AppearancePolicy.iconAction(for: review.tier, platformAllows: supported,
                                                 currentIcon: current, previousFailure: failed != nil)
        switch action {
        case .unchanged:
            failed = nil
            feedback = .idle
        case .unavailable: feedback = .unavailable
        case .awaitingRetry: feedback = .retry
        case .change:
            guard active else { feedback = .idle; return nil }
            inFlight = review
            requestID = UUID()
            feedback = .changing
            return action
        }
        return nil
    }

    /// Reconcile the latest account and wall clock immediately after recording the result.
    @discardableResult
    public mutating func finish(_ ticket: UUID, accepted: Bool, observed: String?) -> Bool {
        guard requestID == ticket, let requested = inFlight else { return false }
        requestID = nil
        inFlight = nil
        let target = AppearancePolicy.alternateIcon(for: requested.tier, platformAllows: true)
        failed = accepted && observed == target ? nil : requested
        return true
    }
}

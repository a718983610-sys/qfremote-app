import Foundation

public enum SigningReminder: String, Equatable {
    case none, settings48Hours, renew24Hours, urgent6Hours
}
public enum SigningFailureReason: String, Equatable {
    case accountAuthentication, network, signingService, deviceLimit, unknown
}
public enum SigningState: Equatable {
    case unknown
    case valid
    case nearingExpiry(SigningReminder)
    case expired
    case renewed // Transient successful-transition marker; then use the observed time state.
    case renewalFailed(SigningFailureReason)
}
public enum SigningModelError: Error, Equatable { case invalidRenewalExpiry }
public struct SigningSnapshot: Equatable {
    public let state: SigningState
    public let timeState: SigningState
    public let reminder: SigningReminder
    public let expiresAt: Date?
    public let lastFailure: SigningFailureReason?
    /// A model expectation, not a real OS signature check. Unknown must stay unknown.
    public var expectedCanLaunch: Bool? {
        switch timeState { case .unknown: return nil; case .expired: return false; default: return true }
    }
}
public struct SigningTransition: Equatable {
    public let eventState: SigningState
    public let next: SigningLifecycle
    public let after: SigningSnapshot
}

/// Free Apple Account seven-day lifecycle, supplied in P31 W3.
/// No installation-time heuristic, certificate parser, Apple account credential or network API.
/// No Membership is stored or accepted here: renewal cannot pause/extend/compensate its clocks.
public struct SigningLifecycle: Equatable {
    public static let freeRefreshInterval: TimeInterval = 7 * 24 * 60 * 60
    public private(set) var expiresAt: Date?
    public private(set) var lastFailure: SigningFailureReason?

    public init(verifiedExpiresAt: Date?) {
        if let date = verifiedExpiresAt, date.timeIntervalSince1970.isFinite { self.expiresAt = date }
        else { self.expiresAt = nil }
        self.lastFailure = nil
    }
    public func assessed(at now: Date) -> SigningSnapshot {
        guard let expiry = expiresAt, now.timeIntervalSince1970.isFinite else {
            return SigningSnapshot(state: .unknown, timeState: .unknown, reminder: .none, expiresAt: nil, lastFailure: lastFailure)
        }
        let remaining = expiry.timeIntervalSince(now)
        let timed: SigningState
        let reminder: SigningReminder
        if remaining <= 0 { timed = .expired; reminder = .none }
        else if remaining <= 6 * 3600 { reminder = .urgent6Hours; timed = .nearingExpiry(reminder) }
        else if remaining <= 24 * 3600 { reminder = .renew24Hours; timed = .nearingExpiry(reminder) }
        else if remaining <= 48 * 3600 { reminder = .settings48Hours; timed = .nearingExpiry(reminder) }
        else { timed = .valid; reminder = .none }
        let display: SigningState
        if timed == .expired { display = .expired } // Expiry is not hidden by a renewal warning.
        else if let failure = lastFailure { display = .renewalFailed(failure) }
        else { display = timed }
        return SigningSnapshot(state: display, timeState: timed, reminder: reminder, expiresAt: expiry, lastFailure: lastFailure)
    }
    public func renewingSucceeded(verifiedExpiresAt newExpiry: Date, at now: Date) throws -> SigningTransition {
        guard newExpiry.timeIntervalSince1970.isFinite, now.timeIntervalSince1970.isFinite, newExpiry > now else { throw SigningModelError.invalidRenewalExpiry }
        let next = SigningLifecycle(verifiedExpiresAt: newExpiry)
        return SigningTransition(eventState: .renewed, next: next, after: next.assessed(at: now))
    }
    public func renewingFailed(reason: SigningFailureReason, at now: Date) -> SigningTransition {
        var next = self
        next.lastFailure = reason // The observed expiry remains byte-for-value unchanged.
        return SigningTransition(eventState: .renewalFailed(reason), next: next, after: next.assessed(at: now))
    }
}

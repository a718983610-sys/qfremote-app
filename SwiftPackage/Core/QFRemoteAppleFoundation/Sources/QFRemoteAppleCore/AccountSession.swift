import Foundation

public enum SessionInvalidationReason: Equatable { case expired, revoked, unknown }
public enum SessionModelError: Error { case emptyAccountIdentifier }

/// A pure representation of a server-provided session. No password, signing identity or network API.
public enum AccountSession: Equatable {
    case signedOut
    case authenticated(accountID: String, expiresAt: Date)
    case invalidated(accountID: String, reason: SessionInvalidationReason, lastKnownExpiry: Date?)

    public static func signedIn(accountID: String, expiresAt: Date) throws -> AccountSession {
        guard !accountID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw SessionModelError.emptyAccountIdentifier
        }
        return .authenticated(accountID: accountID, expiresAt: expiresAt)
    }

    public func evaluated(at now: Date) -> AccountSession {
        switch self {
        case let .authenticated(id, expiry) where expiry <= now:
            return .invalidated(accountID: id, reason: .expired, lastKnownExpiry: expiry)
        default: return self
        }
    }

    public var accountID: String? {
        switch self {
        case .signedOut: return nil
        case let .authenticated(id, _): return id
        case let .invalidated(id, _, _): return id
        }
    }
}

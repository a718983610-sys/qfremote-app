import Foundation

/// Presentation only. No credentials, service errors or entitlement decisions are stored here.
public enum AccountFormFeedback: Equatable, Sendable {
    public enum Operation: Sendable { case signIn, refresh, signOut }
    public enum Field: Hashable, Sendable { case username, password }

    case idle, pending(Operation), failed(Operation), signedOut

    public var busy: Bool {
        if case .pending = self { return true }
        return false
    }

    /// Revalidation and sign-out temporarily clear the account. Don't flash an
    /// empty login form in that interval or invite Password AutoFill.
    public var hidesEntry: Bool {
        self == .pending(.refresh) || self == .pending(.signOut)
    }

    public var isFailure: Bool {
        if case .failed = self { return true }
        return false
    }

    public var message: String? {
        switch self {
        case .idle: return nil
        case .pending(.signIn): return "正在登录…"
        case .pending(.refresh): return "正在重新验证账号…"
        case .pending(.signOut): return "正在退出登录…"
        case .failed(.signIn): return "登录未完成，请检查账号、密码和网络后再试。"
        case .failed(.refresh): return "未能重新验证账号状态；不会使用旧授权。"
        case .failed(.signOut): return "登出未获完整确认，当前不再授权；请重新检查本机和服务端会话。"
        case .signedOut: return "已清除本机会话。"
        }
    }

    /// Return on the username field only moves focus. Go and the button share the
    /// same validation. Check for blanks without rewriting either submitted value.
    public static func nextField(username: String, hasPassword: Bool, fromUsername: Bool = false) -> Field? {
        if username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .username }
        if fromUsername || !hasPassword { return .password }
        return nil
    }
}

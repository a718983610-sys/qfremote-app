import Foundation

/// Fixed first-party destinations. Native credentials and tokens are never part of these links.
public enum AccountWebDestination: String, CaseIterable, Identifiable {
    case register
    case purchase
    case recovery
    case closure
    case feedback

    // Public guidance only, not another account action or feedback submission endpoint.
    public static let feedbackChecklistURL = URL(string: "https://qfremote.top/help/#feedback-privacy-checklist")

    public static let loginServiceHelpURL = URL(string: "https://qfremote.top/help/#login-service-unavailable")

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .register: return "到网页注册账号"
        case .purchase: return "到网页购买密钥"
        case .recovery: return "查看账号恢复说明"
        case .closure: return "查看账户注销说明"
        case .feedback: return "查看求助与反馈说明"
        }
    }

    public var url: URL? {
        var target = URLComponents()
        target.scheme = "https"
        target.host = "app.qfremote.top"
        switch self {
        case .register: target.path = "/register"
        case .purchase:
            target.path = "/"
            target.fragment = "purchase"
        case .recovery:
            target.host = "qfremote.top"
            target.path = "/help/"
            target.fragment = "account-recovery"
        case .closure:
            target.host = "qfremote.top"
            target.path = "/help/"
            target.fragment = "account-closure"
        case .feedback:
            target.host = "qfremote.top"
            target.path = "/help/"
            target.fragment = "contact"
        }
        return target.url
    }
}

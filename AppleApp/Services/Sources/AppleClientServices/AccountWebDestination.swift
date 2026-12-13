import Foundation

/// Fixed first-party destinations. Native credentials and tokens are never part of these links.
public enum AccountWebDestination: String, CaseIterable, Identifiable {
    case register
    case purchase
    case recovery
    case support
    case terms
    case privacy

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .register: return "注册账号"
        case .purchase: return "购买密钥"
        case .recovery: return "找回账号"
        case .support: return "联系客服"
        case .terms: return "用户协议"
        case .privacy: return "隐私说明"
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
        case .recovery: target.path = "/appeal"
        // Keep the trailing slash: nginx redirects document requests for
        // /support to the console, whereas /support/ serves the guest page.
        case .support: target.path = "/support/"
        case .terms: target.path = "/terms"
        case .privacy: target.path = "/privacy"
        }
        return target.url
    }
}

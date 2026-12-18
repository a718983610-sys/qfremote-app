import Foundation

/// Fixed first-party destinations. Native credentials and tokens are never part of these links.
public enum AccountWebDestination: String, CaseIterable, Identifiable {
    case register
    case purchase
    case recovery

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .register: return "注册账号"
        case .purchase: return "购买密钥"
        case .recovery: return "找回账号"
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
        }
        return target.url
    }
}

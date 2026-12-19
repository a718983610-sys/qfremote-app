import Foundation

/// Presentation only. Neither the directory state nor the label grants view access.
public enum ProductDirectoryFeedback: Equatable, Sendable {
    case needsRefresh, checking, unavailable, timedOut, empty, available

    public static func afterDirectoryFailure(_ error: any Error) -> Self {
        if let transportError = error as? URLError, transportError.code == .timedOut {
            return .timedOut
        }
        return .unavailable
    }

    public var message: String {
        switch self {
        case .needsRefresh: return "先刷新已验证设备，再选一台查看。"
        case .checking: return "正在核对可查看设备…"
        case .unavailable: return "无法核对设备，未建立连接。请重试。"
        case .timedOut: return "核对设备超时，请检查网络后重试。"
        case .empty: return "没有已验证、可查看的电脑。"
        case .available: return "选择一台电脑查看。"
        }
    }

    public var refreshTitle: String {
        switch self {
        case .unavailable, .timedOut: return "重新核对设备"
        case .needsRefresh, .checking, .empty, .available: return "刷新已验证设备"
        }
    }
}

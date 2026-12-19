import Foundation

/// Presentation only. Neither the directory state nor the label grants view access.
public enum ProductDirectoryFeedback: Equatable, Sendable {
    case needsRefresh, checking, unavailable, timedOut, networkInterrupted, empty
    case available(count: Int)

    public static let sameNameHint = "如果设备同名，请核对名称下方的设备编号。"

    public struct DeviceRow: Equatable, Sendable {
        public let action: String
        public let identifier: String
        public let accessibilityLabel: String
    }

    public static func deviceRow(name: String, id: String) -> DeviceRow {
        let identifier = "设备编号：\(id)"
        return DeviceRow(action: "只读查看 \(name)", identifier: identifier,
                         accessibilityLabel: "只读查看，\(name)，\(identifier)")
    }

    public static func afterVerifiedDirectory(count: Int) -> Self {
        count > 0 ? .available(count: count) : .empty
    }

    public var accessibilityAnnouncement: String? {
        switch self {
        case .needsRefresh: return nil
        case .checking, .unavailable, .timedOut, .networkInterrupted, .empty, .available: return message
        }
    }

    public static func afterDirectoryFailure(_ error: any Error) -> Self {
        guard let transportError = error as? URLError else { return .unavailable }
        switch transportError.code {
        case .timedOut: return .timedOut
        case .notConnectedToInternet, .networkConnectionLost: return .networkInterrupted
        default: return .unavailable
        }
    }

    public var message: String {
        switch self {
        case .needsRefresh: return "先刷新已验证设备，再选一台查看。"
        case .checking: return "正在核对可查看设备…"
        case .unavailable: return "无法核对设备，未建立连接。请重试。"
        case .timedOut: return "核对设备超时，请检查网络后重试。"
        case .networkInterrupted: return "核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。"
        case .empty: return "没有已验证、可查看的电脑。"
        case .available(let count): return "已核对 \(count) 台可查看的电脑。请选择一台。"
        }
    }

    public var refreshTitle: String {
        switch self {
        case .unavailable, .timedOut, .networkInterrupted: return "重新核对设备"
        case .needsRefresh, .checking, .empty, .available: return "刷新已验证设备"
        }
    }
}

import Foundation

/// Presentation only. Neither the directory state nor the label grants view access.
public enum ProductDirectoryFeedback: Equatable, Sendable {
    case needsRefresh, checking, unavailable, timedOut, networkInterrupted, empty
    case available(count: Int)
    case cancelled, interrupted

    public static let viewRetryTitle = "重新核对设备列表"

    private static var manualViewRetry: String {
        "请点“\(viewRetryTitle)”，再手动选择设备。不会自动重开画面。"
    }

    public static var firstFrameTimeoutMessage: String {
        "等待首帧超时，未显示画面。请检查网络和设备是否在线。" + manualViewRetry
    }

    public static func streamEndMessage(showedFrame: Bool) -> String {
        let outcome = showedFrame ? "只读画面已关闭。" : "未收到可显示的首帧。"
        return outcome + manualViewRetry
    }

    public enum Operation: Equatable, Sendable {
        case directory, initialView, resumeView

        public var failureMessage: String {
            switch self {
            case .directory: return ProductDirectoryFeedback.timedOut.message
            case .initialView: return "本次只读查看未完成。请点“\(ProductDirectoryFeedback.viewRetryTitle)”，再选择设备。"
            case .resumeView: return "未能恢复刚才的画面。请点“\(ProductDirectoryFeedback.viewRetryTitle)”，再选择设备。"
            }
        }

        public func failureMessage(for error: any Error) -> String {
            if self == .directory { return ProductDirectoryFeedback.afterDirectoryFailure(error).message }
            guard let transportError = error as? URLError else { return failureMessage }
            let action = self == .initialView ? "打开只读查看" : "恢复刚才的画面"
            let detail: String
            switch transportError.code {
            case .notConnectedToInternet: detail = "网络不可用"
            case .networkConnectionLost: detail = "连接已中断"
            case .timedOut: detail = "等待超时"
            default: return failureMessage
            }
            return "\(action)未完成：\(detail)。请检查网络，再点“\(ProductDirectoryFeedback.viewRetryTitle)”并重新选择设备。"
        }
    }

    public enum CheckEnd: Sendable { case cancelled, interrupted }

    public func endingCheck(_ reason: CheckEnd) -> Self {
        guard self == .checking else { return self }
        switch reason {
        case .cancelled: return .cancelled
        case .interrupted: return .interrupted
        }
    }

    public static let sameNameHint = "如果设备同名，请核对完整设备编号，不能只凭名称。"

    // Presentation only. Device membership and selection still use device scope.
    public static func deviceNameKey(_ name: String) -> String {
        // Foundation width folding can leave the ideographic space (U+3000)
        // unchanged even when the surrounding full-width letters fold.
        name.replacingOccurrences(of: "\u{3000}", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .folding(options: [.caseInsensitive, .widthInsensitive],
                     locale: Locale(identifier: "en_US_POSIX"))
    }

    public static func similarNameKeys(_ displayedNames: [String]) -> Set<String> {
        var seen = Set<String>()
        var duplicates = Set<String>()
        for name in displayedNames {
            let key = deviceNameKey(name)
            if !key.isEmpty && !seen.insert(key).inserted { duplicates.insert(key) }
        }
        return duplicates
    }

    public static func sameNameHint(for displayedNames: [String]) -> String? {
        similarNameKeys(displayedNames).isEmpty ? nil : sameNameHint
    }


    public struct DeviceRow: Equatable, Sendable {
        public let action: String
        public let identifier: String
        public let accessibilityLabel: String
        public let idDisclosureAccessibilityLabel: String
    }

    public static func deviceRow(name: String, id: String) -> DeviceRow {
        let identifier = "设备编号：\(id)"
        return DeviceRow(action: "只读查看 \(name)", identifier: identifier,
                         accessibilityLabel: "只读查看，\(name)，\(identifier)",
                         idDisclosureAccessibilityLabel: "核对或复制编号：\(name)，\(identifier)")
    }

    public static func afterVerifiedDirectory(count: Int) -> Self {
        count > 0 ? .available(count: count) : .empty
    }

    public var accessibilityAnnouncement: String? {
        switch self {
        case .needsRefresh: return nil
        case .checking, .unavailable, .timedOut, .networkInterrupted, .empty, .available, .cancelled, .interrupted: return message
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

    private static let hiddenDirectoryNote = " 核对完成前，此页不显示设备列表；这不代表设备已被删除或解绑。"

    public var message: String {
        switch self {
        case .needsRefresh: return "先刷新已验证设备，再选一台查看。"
        case .checking: return "正在核对可查看设备…"
        case .unavailable: return "设备列表未确认，未显示设备，也没有建立连接。可点“重新核对设备”重试。" + Self.hiddenDirectoryNote
        case .timedOut: return "核对设备超时，未显示设备列表。请检查网络，再点“重新核对设备”。" + Self.hiddenDirectoryNote
        case .networkInterrupted: return "核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。" + Self.hiddenDirectoryNote
        case .empty: return "没有已验证、可查看的电脑。"
        case .cancelled: return "已取消设备核对，可重新核对设备。"
        case .interrupted: return "设备核对已中断。请点“\(refreshTitle)”手动重试；不会自动连接。" + Self.hiddenDirectoryNote
        case .available(let count): return "已核对 \(count) 台可查看的电脑。请选择一台。"
        }
    }

    /// A directory failure is not a verified empty list or a cancelled check.
    public var offersOfficialFailureHelp: Bool {
        switch self {
        case .unavailable, .timedOut, .networkInterrupted: return true
        case .needsRefresh, .checking, .empty, .available, .cancelled, .interrupted: return false
        }
    }

    public var directoryFailureGuideURL: URL? {
        guard offersOfficialFailureHelp else { return nil }
        return URL(string: "https://qfremote.top/help/#directory-recovery")
    }

    /// An intentional pause is not a service failure, but the same local
    /// recovery instructions remain useful before a manual recheck.
    public var directoryStoppedGuideURL: URL? {
        guard self == .cancelled || self == .interrupted else { return nil }
        return URL(string: "https://qfremote.top/help/#directory-recovery")
    }

    public var firstDeviceGuideURL: URL? {
        guard self == .empty else { return nil }
        return URL(string: "https://qfremote.top/help/#qfcore-guide")
    }

    public var emptyNextStep: String? {
        guard self == .empty else { return nil }
        return "若已在电脑端完成设备登记，请确认两端使用同一账号，再点“重新核对设备”。这一页不会绑定设备或开启远程连接。"
    }

    /// Recovery guidance when VoiceOver lands on the retry button after an announcement.
    public var retryAccessibilityHint: String? {
        switch self {
        case .unavailable: return "设备列表未确认。再次核对不会开启远程查看。"
        case .timedOut: return "上次核对超时，请检查网络后重试。"
        case .networkInterrupted: return "网络连接中断或不可用。恢复后点“重新核对设备”，只核对列表，不会开启查看。"
        case .cancelled: return "已取消。只重新核对列表，不会开启远程查看。"
        case .interrupted: return "上次核对已中断。只重新核对列表，不会开启远程查看。"
        case .needsRefresh, .checking, .empty, .available: return nil
        }
    }

    public var refreshTitle: String {
        switch self {
        case .unavailable, .timedOut, .networkInterrupted, .empty, .cancelled, .interrupted: return "重新核对设备"
        case .needsRefresh, .checking, .available: return "刷新已验证设备"
        }
    }
}

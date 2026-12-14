/// WebKit can finish navigating to an HTTP error page without issuing a load error.
/// Only the main document can invalidate the whole surface; never infer a live session.
public enum SessionPageIssue: Equatable, Sendable {
    case http(Int)
    case emptyDocument
    case unsupportedDocument
    case processTerminated

    public static func response(isMainFrame: Bool, status: Int?, canDisplay: Bool) -> Self? {
        guard isMainFrame else { return nil }
        guard let status else { return .unsupportedDocument }
        switch status {
        case 204, 205: return .emptyDocument
        case 200: return canDisplay ? nil : .unsupportedDocument
        default: return .http(status)
        }
    }

    public var message: String {
        switch self {
        case .http(401), .http(403):
            return "会话页面访问被拒绝，请返回设备列表核对账号及访问权限。"
        case .http(let status):
            return "会话页面暂时不可用（HTTP \(status)），请稍后重试。"
        case .emptyDocument:
            return "服务未返回会话画面，请重试加载。"
        case .unsupportedDocument:
            return "无法显示服务返回的页面，请返回设备列表或重试。"
        case .processTerminated:
            return "会话页面进程已停止，请重试加载或返回设备列表。"
        }
    }
}

/// Presentation only: a loaded page is not evidence of a connected device or a first frame.
/// Resizing does not participate in this state, and only an explicit retry requests a reload.
public struct SessionDisplayState: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case loading
        case pageLoaded
        case failure(String)
    }

    public private(set) var phase: Phase = .loading
    public private(set) var isImmersive = false
    public private(set) var reloadToken = 0
    public private(set) var isRetired = false
    public private(set) var entryChecked = false

    public func accepts(_ attempt: Int) -> Bool {
        if case .failure = phase { return false }
        return !isRetired && reloadToken == attempt
    }

    public mutating func didCheckEntry(attempt: Int) {
        guard accepts(attempt), phase == .loading else { return }
        entryChecked = true
    }

    public mutating func retire() {
        isRetired = true
        entryChecked = false
        isImmersive = false
    }

    public init() {}

    /// Actual window dimensions, not the physical screen. A short keyboard viewport
    /// or compact multitasking pane needs the compact toolbar, not the side rail.
    public func usesSideRail(isPad: Bool, width: Double, height: Double, accessibilitySize: Bool) -> Bool {
        isPad && !isImmersive && !accessibilitySize && width.isFinite && height.isFinite
            && width >= 900 && height >= 440 && width > height
    }

    public mutating func toggleImmersion() {
        guard accepts(reloadToken) else { return }
        isImmersive.toggle()
    }

    public mutating func didLoadPage(attempt: Int) {
        guard accepts(attempt), entryChecked, phase == .loading else { return }
        phase = .pageLoaded
    }

    public mutating func didFail(_ message: String, attempt: Int) {
        // Cancelling a rejected navigation can produce a second, generic delegate error.
        // Preserve the actionable first cause until the user explicitly retries.
        guard accepts(attempt) else { return }
        entryChecked = false
        phase = .failure(message)
        isImmersive = false
    }

    public mutating func retry() {
        guard !isRetired, case .failure = phase else { return }
        phase = .loading
        reloadToken += 1
    }

    /// A first accessibility escape restores the controls; only the next exits the page.
    public mutating func shouldDismissOnEscape() -> Bool {
        if !isImmersive { return true }
        isImmersive = false
        return false
    }
}

/// Describe the local navigation action, not the state of a remote computer.
/// Even .pageLoaded confirms only a document, not a connection or a first frame.
public extension SessionDisplayState.Phase {
    var exitTitle: String {
        switch self {
        case .loading: return "取消并返回"
        case .pageLoaded: return "关闭页面并返回"
        case .failure: return "返回设备列表"
        }
    }

    var exitHint: String {
        switch self {
        case .loading: return "停止等待，返回设备列表。"
        case .pageLoaded: return "关闭本机显示的会话页面，返回设备列表。"
        case .failure: return "离开错误页面，不会自动重试。"
        }
    }
}

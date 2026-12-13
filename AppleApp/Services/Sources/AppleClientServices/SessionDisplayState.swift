/// WebKit can finish navigating to an HTTP error page without issuing a load error.
/// Only the main document can invalidate the whole surface; never infer a live session.
public enum SessionPageIssue: Equatable, Sendable {
    case http(Int)
    case emptyDocument
    case unsupportedDocument
    case processTerminated

    public static func response(isMainFrame: Bool, status: Int?, canDisplay: Bool) -> Self? {
        guard isMainFrame else { return nil }
        if let status {
            switch status {
            case 204, 205: return .emptyDocument
            case 400...599: return .http(status)
            default: break
            }
        }
        return canDisplay ? nil : .unsupportedDocument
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
    public private(set) var keyboardVisible = false
    public private(set) var keyboardDismissals = 0
    private var sceneIsActive = true

    public init() {}

    /// Controls only the local WebKit surface. A loaded document is not proof of
    /// a remote first frame, nor does this change server-side session permissions.
    public var acceptsLocalInput: Bool { sceneIsActive && phase == .pageLoaded }

    public mutating func setSceneActive(_ active: Bool) {
        guard active != sceneIsActive else { return }
        sceneIsActive = active
        if !active { dismissLocalKeyboard() }
    }

    public mutating func keyboardChanged(visible: Bool) {
        if visible && !acceptsLocalInput {
            // A delayed show notification must not restore a covered editor.
            dismissLocalKeyboard()
            return
        }
        keyboardVisible = visible
    }

    public mutating func dismissLocalKeyboard() {
        // Hardware keyboard focus may exist without software keyboard notifications.
        keyboardVisible = false
        keyboardDismissals += 1
    }

    public enum ToolbarLayout: Equatable, Sendable { case inline, stacked, actionsOnly }

    /// Reserve space for three 44 pt controls before the device title. A short
    /// software-keyboard viewport must not be consumed by a large two-line title.
    public func toolbarLayout(width: Double, height: Double, accessibilitySize: Bool) -> ToolbarLayout {
        guard width.isFinite, height.isFinite, width >= 240, height > 0 else { return .actionsOnly }
        if accessibilitySize { return height >= 360 ? .stacked : .actionsOnly }
        if keyboardVisible && width < 320 { return height >= 300 ? .stacked : .actionsOnly }
        return .inline
    }

    /// Actual window dimensions, not the physical screen. A short keyboard viewport
    /// or compact multitasking pane needs the compact toolbar, not the side rail.
    public func usesSideRail(isPad: Bool, width: Double, height: Double, accessibilitySize: Bool) -> Bool {
        isPad && !isImmersive && !accessibilitySize && width.isFinite && height.isFinite
            && width >= 900 && height >= 440 && width > height
    }

    public mutating func toggleImmersion() {
        if case .failure = phase { return }
        isImmersive.toggle()
    }

    public mutating func didLoadPage() {
        guard case .loading = phase else { return }
        phase = .pageLoaded
    }

    public mutating func didFail(_ message: String) {
        // Cancelling a rejected navigation can produce a second, generic delegate error.
        // Preserve the actionable first cause until the user explicitly retries.
        if case .failure = phase { return }
        phase = .failure(message)
        isImmersive = false
        dismissLocalKeyboard()
    }

    public mutating func retry() {
        guard case .failure = phase else { return }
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

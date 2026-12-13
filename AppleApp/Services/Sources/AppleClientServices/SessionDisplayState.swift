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

    public init() {}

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
        phase = .failure(message)
        isImmersive = false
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

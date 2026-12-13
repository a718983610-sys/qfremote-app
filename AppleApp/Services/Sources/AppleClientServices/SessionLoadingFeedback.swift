import Foundation

/// A local hint only. A slow page is not evidence of a failed or connected device.
/// Disappearing, switching scenes and starting a retry invalidate a pending hint.
public struct SessionLoadingFeedback: Sendable {
    public static let hintDelay: Duration = .seconds(12)
    public private(set) var showsHint = false
    private var pending: UUID?

    public init() {}

    @discardableResult
    public mutating func begin(active: Bool) -> UUID? {
        showsHint = false
        pending = active ? UUID() : nil
        return pending
    }

    public mutating func didWait(_ ticket: UUID) {
        guard ticket == pending else { return }
        pending = nil
        showsHint = true
    }
}

import Foundation

/// A local hint only. A slow page is not evidence of a failed or connected device.
/// Disappearing, switching scenes and starting a retry invalidate a pending hint.
public struct SessionLoadingFeedback: Sendable {
    public static let hintDelay: Duration = .seconds(12)
    public private(set) var showsHint = false
    private var pending: UUID?
    private var owner: Int?

    public init() {}

    @discardableResult
    public mutating func begin(active: Bool, attempt: Int = 0) -> UUID? {
        owner = active ? attempt : nil
        showsHint = false
        pending = active ? UUID() : nil
        return pending
    }

    /// The wait can include verification before a document is even requested.
    /// A replacement cover can render once before its new task starts.
    public func hint(for attempt: Int, active: Bool) -> String? {
        guard active, showsHint, owner == attempt else { return nil }
        return "等待时间较长。你可以继续等待，或返回设备列表。"
    }

    public mutating func didWait(_ ticket: UUID) {
        guard ticket == pending else { return }
        pending = nil
        showsHint = true
    }
}

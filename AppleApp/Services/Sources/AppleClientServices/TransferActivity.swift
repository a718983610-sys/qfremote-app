/// One local, user-initiated operation at a time. The row identifier is only
/// used for equality: progress never contains a file name, text payload or ID.
public struct TransferActivity: Equatable, Sendable {
    public enum Action: Equatable, Sendable {
        case sendFile, sendText
        case download(String), previewText(String), confirmSave(String)
    }

    private var current: Action?
    public init() {}
    public var busy: Bool { current != nil }

    /// Disabled controls alone do not stop two tasks queued by rapid taps.
    public mutating func begin(_ action: Action) -> Bool {
        guard current == nil else { return false }
        current = action
        return true
    }

    public mutating func finish() { current = nil }

    /// Keep the operation reserved until its follow-up refresh returns, but
    /// never display "sending" or "confirming" for that separate read.
    public func fileTitle(refreshing: Bool) -> String {
        current == .sendFile && !refreshing ? "正在发送文件…" : "发送到所选设备"
    }

    public func textTitle(refreshing: Bool) -> String {
        current == .sendText && !refreshing ? "正在发送文字…" : "发送文字到所选设备"
    }

    public func progress(for id: String, refreshing: Bool) -> String? {
        guard !refreshing, !id.isEmpty else { return nil }
        switch current {
        case .download(id): return "正在下载文件…"
        case .previewText(id): return "正在拉取文字，确认后才会写入剪贴板。"
        case .confirmSave(id): return "正在等待送达回执…"
        default: return nil
        }
    }
}

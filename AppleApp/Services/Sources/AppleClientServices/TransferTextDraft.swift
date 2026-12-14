/// Only handles text already provided by the editor or an explicit system
/// PasteButton callback. Never reads the pasteboard or retains a rejected value.
public struct TransferTextDraft: Sendable {
    public enum Issue: Equatable, Sendable {
        case empty, multiple, tooLong

        public var message: String {
            switch self {
            case .empty: return "没有可粘贴的文字。请重新复制后再试。"
            case .multiple: return "未粘贴。请一次只复制一段文字。"
            case .tooLong: return "未粘贴。请将文字分成每段不超过 \(pasteLimit) 个字符再试。"
            }
        }
    }

    public static let pasteLimit = 8192
    public private(set) var text = ""
    public private(set) var issue: Issue?

    public init() {}

    /// The earlier draft remains editable, but is not the requested paste.
    public var readyText: String { issue == nil ? text : "" }

    public mutating func paste(_ values: [String]) {
        guard let value = values.first else { issue = .empty; return }
        guard values.count == 1 else { issue = .multiple; return }
        guard !value.isEmpty else { issue = .empty; return }
        // Same Character limit as before. Inspect at most one past that limit
        // and reject the entire paste instead of quietly keeping a prefix.
        let limit = Self.pasteLimit
        guard value.prefix(limit + 1).count <= limit else { issue = .tooLong; return }
        text = value
        issue = nil
    }

    public mutating func edit(_ value: String) {
        guard !text.utf8.elementsEqual(value.utf8) else { return }
        text = value
        issue = nil
    }

    public mutating func keepDraft() { issue = nil }
}

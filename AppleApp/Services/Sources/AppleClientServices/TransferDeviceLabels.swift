import Foundation

/// Presentation only. A sender-supplied tag is not a verified device identity.
/// Disambiguation is scoped to this roster; the picker still uses the original IDs.
public struct TransferDeviceLabels {
    private let titles: [String: String]
    public let hasNamesakes: Bool

    public init(_ devices: [TransferDevice]?) {
        let nodes = Dictionary(grouping: devices ?? [], by: \.nodeID)
        let current = nodes.values.compactMap { group -> TransferDevice? in
            guard group.count == 1, let item = group.first, !item.stale,
                  !Self.clean(item.nodeID).isEmpty else { return nil }
            return item
        }
        let names = Dictionary(grouping: current) { item in
            Self.title(item).folding(options: [.caseInsensitive, .widthInsensitive],
                                      locale: Locale(identifier: "en_US_POSIX"))
        }
        var labels: [String: String] = [:]
        hasNamesakes = names.values.contains { $0.count > 1 }
        for peers in names.values {
            for (index, item) in peers.sorted(by: { $0.nodeID < $1.nodeID }).enumerated() {
                var label = Self.title(item)
                if peers.count > 1 {
                    let os = Self.clean(item.os)
                    if !os.isEmpty { label += " · \(os)" }
                    label += " · 同名 \(index + 1)/\(peers.count)"
                }
                labels[item.nodeID] = label
            }
        }
        titles = labels
    }

    public func source(_ node: String) -> String {
        if Self.clean(node).isEmpty { return "未注明" }
        if node == LiveTransferAPI.localFromNode { return "Apple 客户端（具体设备未核实）" }
        guard let title = titles[node] else { return "设备未核实" }
        return "设备「\(title)」"
    }

    public func destination(_ node: String) -> String {
        titles[node] ?? "设备未核实"
    }

    public func option(_ item: TransferDevice) -> String {
        guard let title = titles[item.nodeID] else { return "设备未核实" }
        return item.online ? title : "\(title)（离线，暂存待收）"
    }

    private static func title(_ item: TransferDevice) -> String {
        let name = clean(item.name)
        return name.isEmpty ? "未命名设备" : name
    }

    private static func clean(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
}

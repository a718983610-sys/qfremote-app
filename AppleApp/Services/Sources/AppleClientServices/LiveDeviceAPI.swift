import Foundation

/// /home/api/stats returns an account-scoped nodeid and an explicit freshness bit.
/// A same-name or same-status match is not evidence of identity. Legacy resolve
/// DTOs remain readable for diagnostics; the session path never guesses a target.
public struct LiveDevice: Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let os: String
    public let group: String
    public let online: Bool
    public let nodeID: String?
    /// nil means no freshness evidence, not a fresh observation.
    public let stale: Bool?

    public init(id: String, name: String, os: String, group: String, online: Bool, nodeID: String?, stale: Bool? = nil) {
        self.id = id; self.name = name; self.os = os; self.group = group
        self.online = online; self.nodeID = nodeID; self.stale = stale
    }

    public var canConnect: Bool {
        guard let nodeID, LiveDeviceAPI.validNodeID(nodeID) == nodeID else { return false }
        return online && stale == false
    }

    public var availabilityText: String {
        guard nodeID != nil else { return "标识待确认" }
        if !online { return "离线" }
        return stale == false ? "在线" : "状态待刷新"
    }
}

public struct LiveStatsItem: Equatable, Sendable {
    public let name: String
    public let os: String
    public let group: String
    public let online: Bool
    public let nodeID: String?
    public let stale: Bool?
    public init(name: String, os: String, group: String, online: Bool,
                nodeID: String? = nil, stale: Bool? = nil) {
        self.name = name; self.os = os; self.group = group; self.online = online
        self.nodeID = nodeID; self.stale = stale
    }
}

public struct LiveResolveCandidate: Equatable, Sendable {
    public let nodeID: String
    public let online: Bool
    public init(nodeID: String, online: Bool) { self.nodeID = nodeID; self.online = online }
}

public enum LiveResolveResult: Equatable, Sendable {
    case resolved(nodeID: String, online: Bool)
    case offline(nodeID: String)
    case ambiguous(candidates: [LiveResolveCandidate])
    /// NOT_FOUND／TIMEOUT／未知 code／缺 nodeid：本轮未解析，不编造 id。
    case unresolved

    public var candidates: [LiveResolveCandidate] {
        switch self {
        case .resolved(let id, let online): return [LiveResolveCandidate(nodeID: id, online: online)]
        case .offline(let id): return [LiveResolveCandidate(nodeID: id, online: false)]
        case .ambiguous(let list): return list
        case .unresolved: return []
        }
    }
}

public struct LiveCookiePair: Equatable, Sendable {
    public let name: String
    public let value: String
    public init(name: String, value: String) { self.name = name; self.value = value }
}

public struct LiveDeviceAPI: Sendable {
    public let http: LiveHTTP
    public init(http: LiveHTTP = LiveHTTP()) { self.http = http }

    public func fetchDevices(cookie: String, expectedUser: String) async throws -> [LiveDevice] {
        let data = try await readEntry("/home/api/stats", cookie: cookie)
        return try Self.devices(data, expectedUser: expectedUser)
    }

    static func devices(_ data: Data, expectedUser: String) throws -> [LiveDevice] {
        pair(items: try parseStats(data, expectedUser: expectedUser))
    }

    private struct Stats: Decodable {
        let ok: Bool
        let user: String?
        let devices: [Row]
        struct Row: Decodable {
            let nodeid, name, os, group: String?
            let online, stale: Bool?
        }
    }

    public static func parseStats(_ data: Data, expectedUser: String? = nil) throws -> [LiveStatsItem] {
        // Codable keeps 1/0 from bridging to true/false. A null snapshot is not an empty list.
        guard let root = try? JSONDecoder().decode(Stats.self, from: data), root.ok else {
            throw RemoteEntryIssue.unverified
        }
        if let expectedUser, expectedUser.isEmpty || root.user != expectedUser {
            throw RemoteEntryIssue.accountChanged
        }
        let items: [LiveStatsItem] = root.devices.compactMap { row in
            guard let name = row.name?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !name.isEmpty else { return nil }
            return LiveStatsItem(name: name, os: row.os ?? "", group: row.group ?? "",
                                 online: row.online == true, nodeID: row.nodeid.flatMap(validNodeID),
                                 stale: row.stale)
        }
        // Never treat a malformed snapshot as "no devices" or ignore conflicting unnamed rows.
        if expectedUser != nil && items.count != root.devices.count { throw RemoteEntryIssue.unverified }
        return items
    }

    static func validNodeID(_ raw: String) -> String? {
        let bare = LiveHTTP.bareNodeID(raw)
        // Mesh node IDs use a URL-safe alphabet including $ and @. No second prefix,
        // path, whitespace or encoded separators may survive normalisation.
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@$-_")
        guard !bare.isEmpty, bare.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
        return bare
    }

    public static func parseResolve(_ data: Data) throws -> LiveResolveResult {
        let root = try LiveHTTP.jsonObject(data)
        let nodeID = (root["nodeid"] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        if root["ok"] as? Bool == true, !nodeID.isEmpty {
            return .resolved(nodeID: LiveHTTP.bareNodeID(nodeID), online: root["online"] as? Bool ?? false)
        }
        switch root["code"] as? String {
        case "OFFLINE" where !nodeID.isEmpty:
            return .offline(nodeID: LiveHTTP.bareNodeID(nodeID))
        case "AMBIGUOUS":
            guard let raw = root["candidates"] as? [Any] else { return .unresolved }
            var candidates: [LiveResolveCandidate] = []
            for entry in raw {
                guard let item = entry as? [String: Any],
                      let id = (item["nodeid"] as? String)?.trimmingCharacters(in: .whitespaces),
                      !id.isEmpty else { return .unresolved }
                candidates.append(LiveResolveCandidate(nodeID: LiveHTTP.bareNodeID(id),
                                                       online: item["online"] as? Bool ?? false))
            }
            return candidates.isEmpty ? .unresolved : .ambiguous(candidates: candidates)
        default:
            return .unresolved
        }
    }

    /// Only use the identifier on this exact row. Repeated groups may report the
    /// same node. Conflicting reports must never be resolved by "first row wins".
    public static func pair(items: [LiveStatsItem]) -> [LiveDevice] {
        var first: [String: LiveStatsItem] = [:]
        var conflicting = Set<String>()
        for item in items {
            guard let id = item.nodeID else { continue }
            if let other = first[id] {
                if other.name != item.name || other.online != item.online ||
                    other.stale != item.stale || other.os != item.os {
                    conflicting.insert(id)
                }
            } else { first[id] = item }
        }
        var seen = Set<String>()
        return items.enumerated().compactMap { index, item in
            if let node = item.nodeID, !seen.insert(node).inserted { return nil }
            let node = item.nodeID.flatMap { conflicting.contains($0) ? nil : $0 }
            return LiveDevice(id: node ?? "unresolved:\(index)", name: item.name, os: item.os,
                              group: item.group, online: item.online, nodeID: node, stale: item.stale)
        }
    }

    public static func resolvePath(name: String) -> String {
        var components = URLComponents()
        components.path = "/api/device/resolve"
        components.queryItems = [URLQueryItem(name: "name", value: name)]
        return components.percentEncodedQuery.map { "/api/device/resolve?\($0)" } ?? "/api/device/resolve"
    }

    /// 远控深链（桌面 viewmode=11）；nodeId 剥 node// 前缀，空 id 返回 nil 不拼坏链。
    public static func sessionURL(nodeID: String, viewMode: Int = 11,
                                  baseURL: URL = URL(string: "https://app.qfremote.top")!) -> URL? {
        guard let bare = validNodeID(nodeID), RemoteEntryCheck.sameOrigin(baseURL),
              let host = baseURL.host else { return nil }
        // 与网页 encodeURIComponent 同口径（nodeId 含 $ 等字符须转义）。
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        guard let encoded = bare.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "https://\(host)/console-engine/?node=\(encoded)&viewmode=\(viewMode)&qfm=frame&hide=31")
    }

    /// Cookie 头串 → name=value 对（供 WKWebsiteDataStore 注入）；值可含 "="。
    public static func cookiePairs(_ header: String) -> [LiveCookiePair] {
        header.split(separator: ";").compactMap { part in
            let trimmed = part.trimmingCharacters(in: .whitespaces)
            guard let eq = trimmed.firstIndex(of: "=") else { return nil }
            let name = String(trimmed[..<eq]).trimmingCharacters(in: .whitespaces)
            let value = String(trimmed[trimmed.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty else { return nil }
            return LiveCookiePair(name: name, value: value)
        }
    }
}

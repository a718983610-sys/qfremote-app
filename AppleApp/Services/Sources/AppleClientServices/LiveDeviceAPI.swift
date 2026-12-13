import Foundation

/// 真设备清单与远控深链（与安卓 device_list_fetcher 同口径）：
/// - GET /home/api/stats（Cookie）回 {ok,user,devices:[{name,os,group,online}]}，无 nodeId。
/// - GET /api/device/resolve?name= 回 {ok,nodeid,online}／{code:OFFLINE,nodeid}／
///   {code:AMBIGUOUS,candidates:[{nodeid,online}]}；其余 code 视为未解析。
/// - 远控深链同网页 sessionDeepLink：/console-engine/?node=<bare>&viewmode=11&qfm=frame&hide=31
///   （viewmode 桌面=11，webapp qf-schema 与 windows/devices.js 实证）。
public struct LiveDevice: Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let os: String
    public let group: String
    public let online: Bool
    /// 裸 nodeId；resolve 未成功时为 nil（行保留展示、不可连接，不静默丢设备）。
    public let nodeID: String?

    public init(id: String, name: String, os: String, group: String, online: Bool, nodeID: String?) {
        self.id = id; self.name = name; self.os = os; self.group = group
        self.online = online; self.nodeID = nodeID
    }

    public var canConnect: Bool { online && nodeID != nil }
}

public struct LiveStatsItem: Equatable, Sendable {
    public let name: String
    public let os: String
    public let group: String
    public let online: Bool
    public init(name: String, os: String, group: String, online: Bool) {
        self.name = name; self.os = os; self.group = group; self.online = online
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

    /// 拉真列表：stats 失败抛错（不拿空列表冒充零设备）；单个 resolve 失败只让该行不可连。
    public func fetchDevices(cookie: String) async throws -> [LiveDevice] {
        let (data, response) = try await http.request("/home/api/stats", cookie: cookie)
        guard response.statusCode == 200 else { throw ClientServiceError.unavailable }
        let items = try Self.parseStats(data)
        let names = Self.uniqueNames(items)
        var resolved: [String: LiveResolveResult] = [:]
        await withTaskGroup(of: (String, LiveResolveResult).self) { group in
            for name in names {
                group.addTask { [http] in
                    (name, await Self.resolve(name: name, cookie: cookie, http: http))
                }
            }
            for await (name, result) in group { resolved[name] = result }
        }
        return Self.pair(items: items, resolvedByName: resolved)
    }

    private static func resolve(name: String, cookie: String, http: LiveHTTP) async -> LiveResolveResult {
        do {
            let (data, response) = try await http.request(resolvePath(name: name), cookie: cookie)
            guard response.statusCode == 200 else { return .unresolved }
            return try parseResolve(data)
        } catch {
            return .unresolved
        }
    }

    // MARK: - 纯映射（可单测）

    public static func parseStats(_ data: Data) throws -> [LiveStatsItem] {
        let root = try LiveHTTP.jsonObject(data)
        guard root["ok"] as? Bool == true else { throw ClientServiceError.invalidResponse }
        // devices 为 null＝服务端没取到节点图，不是零设备：抛错，不按空列表处理。
        guard let raw = root["devices"] as? [Any] else { throw ClientServiceError.invalidResponse }
        return raw.compactMap { entry in
            guard let item = entry as? [String: Any],
                  let name = (item["name"] as? String)?.trimmingCharacters(in: .whitespaces),
                  !name.isEmpty else { return nil }
            return LiveStatsItem(name: name,
                                 os: item["os"] as? String ?? "",
                                 group: item["group"] as? String ?? "",
                                 online: item["online"] as? Bool ?? false)
        }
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

    public static func uniqueNames(_ items: [LiveStatsItem]) -> [String] {
        var seen = Set<String>()
        return items.compactMap { seen.insert($0.name).inserted ? $0.name : nil }
    }

    /// 同名配对（安卓同口径）：优先 online 一致的候选，否则取第一个未用候选；
    /// 一个 nodeId 一轮只认一个 stats 项；同一 nodeId 只留一行。
    public static func pair(items: [LiveStatsItem],
                            resolvedByName: [String: LiveResolveResult]) -> [LiveDevice] {
        var unusedByName: [String: [LiveResolveCandidate]] = [:]
        for (name, result) in resolvedByName { unusedByName[name] = result.candidates }
        var seenNodeIDs = Set<String>()
        var unresolvedCount: [String: Int] = [:]
        var out: [LiveDevice] = []
        for item in items {
            var unused = unusedByName[item.name] ?? []
            let pickIndex = unused.firstIndex(where: { $0.online == item.online }) ?? (unused.isEmpty ? nil : 0)
            var nodeID: String?
            if let pickIndex {
                nodeID = unused.remove(at: pickIndex).nodeID
                unusedByName[item.name] = unused
            }
            if let nodeID {
                guard seenNodeIDs.insert(nodeID).inserted else { continue }
                out.append(LiveDevice(id: nodeID, name: item.name, os: item.os,
                                      group: item.group, online: item.online, nodeID: nodeID))
            } else {
                let occurrence = unresolvedCount[item.name, default: 0]
                unresolvedCount[item.name] = occurrence + 1
                out.append(LiveDevice(id: "unresolved-\(item.name)-\(occurrence)", name: item.name,
                                      os: item.os, group: item.group, online: item.online, nodeID: nil))
            }
        }
        return out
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
        let bare = LiveHTTP.bareNodeID(nodeID.trimmingCharacters(in: .whitespaces))
        guard !bare.isEmpty, baseURL.scheme == "https", let host = baseURL.host else { return nil }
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

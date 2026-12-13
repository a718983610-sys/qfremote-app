import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum RemoteEntryIssue: Error, Equatable, Sendable {
    case accountChanged, restricted, expired, offline, unavailableTarget, stale, unverified, network, wrongDocument

    public var message: String {
        switch self {
        case .accountChanged: return "登录状态已变化，请返回并重新登录。"
        case .restricted: return "当前账号没有远控权限，请返回核对账号状态。"
        case .expired: return "当前使用资格已到期，请返回核对会员状态。"
        case .offline: return "这台设备已离线，请确认电脑已联网后重试。"
        case .unavailableTarget: return "无法确认原来的设备，请返回刷新列表，重新选择。"
        case .stale: return "设备在线状态尚未更新，请稍后重试。"
        case .unverified: return "未能核实账号或设备状态，请稍后重试。"
        case .network: return "网络连接不可用，请检查网络后手动重试。"
        case .wrongDocument: return "返回的页面与所选会话不一致，已停止加载。请返回刷新设备列表。"
        }
    }
}

/// Read-only, per-attempt checks. This is not an authorization grant. The upstream
/// engine must still authorize the user and target. No cookies or responses are cached.
public enum RemoteEntryCheck {
    public static func sameOrigin(_ url: URL) -> Bool {
        url.scheme == "https" && url.host == "app.qfremote.top" && (url.port ?? 443) == 443 &&
            url.user == nil && url.password == nil
    }

    /// Check the main action, main response and final document, not just the hostname.
    /// Reject duplicate parameters and different nodes even on the trusted origin.
    public static func matchesDocument(_ url: URL?, expected: URL) -> Bool {
        guard let url, sameOrigin(url), sameOrigin(expected),
              let actual = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let original = URLComponents(url: expected, resolvingAgainstBaseURL: false),
              actual.percentEncodedPath == "/console-engine/",
              original.percentEncodedPath == actual.percentEncodedPath,
              actual.fragment == nil, let items = actual.queryItems,
              let wanted = original.queryItems, items.count == 4, wanted.count == 4 else { return false }
        return items.sorted { $0.name < $1.name } == wanted.sorted { $0.name < $1.name }
    }

    private struct Me: Decodable {
        let ok: Bool
        let username: String
        let forceLogout: Bool?
        let decision: Decision
        struct Decision: Decodable {
            let username, code: String
            let allow: Bool
            let forceLogout: Bool?
        }
    }

    static func verifyAccount(_ data: Data, expectedUser: String) throws {
        // server/ext/server.js returns evaluate(channel: "software") as "decision".
        // Don't infer access from a plan label, trial, webEnabled, or a cached tier.
        guard let me = try? JSONDecoder().decode(Me.self, from: data), me.ok else {
            throw RemoteEntryIssue.unverified
        }
        guard !expectedUser.isEmpty, me.username == expectedUser, me.decision.username == expectedUser,
              me.forceLogout != true, me.decision.forceLogout != true else { throw RemoteEntryIssue.accountChanged }
        guard let root = try? LiveHTTP.jsonObject(data), let ban = root["activeBan"] else {
            throw RemoteEntryIssue.unverified
        }
        guard ban is NSNull else { throw RemoteEntryIssue.restricted }
        guard me.decision.allow && me.decision.code == "OK" else {
            if ["G2", "G5"].contains(me.decision.code) { throw RemoteEntryIssue.expired }
            throw RemoteEntryIssue.restricted
        }
    }

    /// Check ownership between requests as well. Logout or backgrounding during
    /// the first read must not start another read in an obsolete presentation.
    @MainActor static func recheck(_ selected: LiveDevice, expectedUser: String,
                                   continuing: () -> Bool, read: (String) async throws -> Data) async throws {
        guard selected.canConnect else { throw RemoteEntryIssue.unavailableTarget }
        guard !Task.isCancelled && continuing() else { throw CancellationError() }
        let me = try await read("/license/api/me")
        guard !Task.isCancelled && continuing() else { throw CancellationError() }
        try verifyAccount(me, expectedUser: expectedUser)
        let stats = try await read("/home/api/stats")
        guard !Task.isCancelled && continuing() else { throw CancellationError() }
        try verifyTarget(selected, in: LiveDeviceAPI.devices(stats, expectedUser: expectedUser))
    }

    static func verifyTarget(_ selected: LiveDevice, in devices: [LiveDevice]) throws {
        guard selected.canConnect, let id = selected.nodeID,
              let current = devices.first(where: { $0.nodeID == id }), current.name == selected.name else {
            throw RemoteEntryIssue.unavailableTarget
        }
        guard current.online else { throw RemoteEntryIssue.offline }
        guard current.canConnect else { throw RemoteEntryIssue.stale }
    }
}

extension LiveDeviceAPI {
    func readEntry(_ path: String, cookie: String) async throws -> Data {
        try Task.checkCancellation()
        guard RemoteEntryCheck.sameOrigin(http.baseURL), !cookie.isEmpty else { throw RemoteEntryIssue.unverified }
        let (data, response) = try await http.request(path, cookie: cookie, requireDirectResponse: true)
        try Task.checkCancellation()
        switch response.statusCode {
        case 200: return data
        case 401: throw RemoteEntryIssue.accountChanged
        case 403: throw RemoteEntryIssue.restricted
        default: throw RemoteEntryIssue.unverified
        }
    }

    /// Called after an explicit selection and again on each explicit retry.
    @MainActor public func recheck(_ selected: LiveDevice, cookie: String, expectedUser: String,
                                   continuing: () -> Bool) async throws {
        try await RemoteEntryCheck.recheck(selected, expectedUser: expectedUser, continuing: continuing) { path in
            try await readEntry(path, cookie: cookie)
        }
    }
}

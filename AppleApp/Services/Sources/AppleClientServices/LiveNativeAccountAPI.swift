import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import QFRemoteAppleCore

/// 真实账号 API（2026-12-13 父线接手豆包①）。
///
/// 服务端现行真实契约（无原生 bearer 端点，如实登记）：
/// - POST /qf-login（application/x-www-form-urlencoded，username/password）
///   经 loginshim 换发 MeshCentral 会话 cookie；失败/封禁带 x-qf-login-result 头。
/// - GET /license/api/me（cookie 鉴权）回 buildStatusView + decision。
/// - GET /logout 清会话。
/// 因此 ShortCredential.bearer 承载的是会话 Cookie 头串，存 KeychainVault，
/// 有效期按 ShortCredential 口径封顶 1 小时（isUsable），到期走 revalidate 失败即清。
/// 服务端将来提供原生短令牌端点时，只换本类内部实现，coordinator 口径不变。
@MainActor public final class LiveNativeAccountAPI: NativeAccountAPI {
    public let baseURL: URL
    private let session: URLSession
    /// 本机设备码：由调用方注入（identifierForVendor 派生），不硬编码。
    private let deviceID: String

    public var isConfigured: Bool { baseURL.scheme == "https" && !deviceID.isEmpty }

    public init(baseURL: URL = URL(string: "https://app.qfremote.top")!,
                deviceID: String,
                session: URLSession? = nil) {
        self.baseURL = baseURL
        self.deviceID = deviceID
        if let session { self.session = session }
        else {
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieAcceptPolicy = .always
            config.timeoutIntervalForRequest = 15
            self.session = URLSession(configuration: config)
        }
    }

    public func authenticate(username: String, password: String) async throws -> (ShortCredential, VerifiedAccount) {
        guard isConfigured else { throw ClientServiceError.unavailable }
        var request = URLRequest(url: baseURL.appendingPathComponent("qf-login"))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var fields = URLComponents()
        fields.queryItems = [URLQueryItem(name: "username", value: username),
                             URLQueryItem(name: "password", value: password)]
        request.httpBody = fields.percentEncodedQuery?.data(using: .utf8)
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClientServiceError.invalidResponse }
        // 封禁/冻结/锁定由垫片头明示，一律不建会话（与网页端同口径）。
        if http.value(forHTTPHeaderField: "x-qf-login-result") != nil {
            throw ClientServiceError.unavailable
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: http.allHeaderFields as? [String: String] ?? [:],
                                         for: baseURL)
        let stored = session.configuration.httpCookieStorage?.cookies(for: baseURL) ?? []
        let all = cookies.isEmpty ? stored : cookies
        guard !all.isEmpty else { throw ClientServiceError.unavailable }
        let cookieHeader = all.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        let expiry = Date().addingTimeInterval(3600)
        let credential = ShortCredential(bearer: cookieHeader, expiresAt: expiry, deviceID: deviceID)
        let account = try await fetchMe(cookieHeader: cookieHeader, credential: credential)
        return (credential, account)
    }

    public func refresh(_ credential: ShortCredential) async throws -> VerifiedAccount {
        guard isConfigured, credential.isUsable(at: Date()) else { throw ClientServiceError.unavailable }
        return try await fetchMe(cookieHeader: credential.bearer, credential: credential)
    }

    public func revoke(_ credential: ShortCredential) async throws {
        var request = URLRequest(url: baseURL.appendingPathComponent("logout"))
        request.setValue(credential.bearer, forHTTPHeaderField: "Cookie")
        _ = try await session.data(for: request)
        session.configuration.httpCookieStorage?.removeCookies(since: .distantPast)
    }

    private func fetchMe(cookieHeader: String, credential: ShortCredential) async throws -> VerifiedAccount {
        var request = URLRequest(url: baseURL.appendingPathComponent("license/api/me"),
                                 cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("no-cache, no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw ClientServiceError.unavailable
        }
        return try Self.mapMe(data: data, credential: credential, now: Date())
    }

    /// buildStatusView 是权益快照，不是授权决定。用强类型区分布尔、时间戳和空值；
    /// 数字 1 不能当作已激活，损坏的到期日也不能当作无期限。
    private struct Status: Decodable {
        let ok: Bool
        let username: String
        let forceLogout: Bool?
        let hasKey: Bool?
        let keyLifecycle, keyPlan: String?
        let keyDurationHours, keyExpiresMs, trialExpiresMs: Double?
        let entitlement: Entitlement?

        struct Entitlement: Decodable {
            let proActive: Bool
            let proUntil: Double?

            private enum CodingKeys: CodingKey { case proActive, proUntil }
            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: CodingKeys.self)
                proActive = try fields.decode(Bool.self, forKey: .proActive)
                // proState 对存量及活动长期权益明确下发 null。缺字段不是 null。
                proUntil = try fields.decode(Double?.self, forKey: .proUntil)
            }
        }
    }

    public static func mapMe(data: Data, credential: ShortCredential, now: Date) throws -> VerifiedAccount {
        guard let status = try? JSONDecoder().decode(Status.self, from: data),
              status.ok, !status.username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ClientServiceError.invalidResponse
        }
        if status.forceLogout == true { throw ClientServiceError.unavailable }

        let activated = status.hasKey == true && status.keyLifecycle == "activated"
        let standard: MembershipLedger
        if activated, status.keyPlan == "permanent", status.keyExpiresMs == nil, status.keyDurationHours == nil {
            standard = MembershipLedger(validity: .permanent, source: .paid)
        } else if activated, let plan = status.keyPlan, ["d1", "d7", "d30", "trial", "reward3"].contains(plan),
                  let ms = status.keyExpiresMs, ms > now.timeIntervalSince1970 * 1000 {
            let source: EntitlementSource = plan == "trial" || plan == "reward3" ? .activity : .paid
            standard = MembershipLedger(validity: .until(Date(timeIntervalSince1970: ms / 1000)), source: source)
        } else if let ms = status.trialExpiresMs, ms > now.timeIntervalSince1970 * 1000 {
            standard = MembershipLedger(validity: .until(Date(timeIntervalSince1970: ms / 1000)), source: .activity)
        } else {
            standard = MembershipLedger()
        }

        var pro = MembershipLedger()
        if let entitlement = status.entitlement, entitlement.proActive {
            // 跨到期边界的回包不能把已结束的 Pro 续到会话末尾。
            // 只有服务端明确给出 null 才以本次会话为上限；不推断购买来源。
            let expiry = entitlement.proUntil.map { Date(timeIntervalSince1970: $0 / 1000) } ?? credential.expiresAt
            if expiry > now { pro = MembershipLedger(validity: .until(expiry), source: .unknown) }
        }
        let session = try AccountSession.signedIn(accountID: status.username, expiresAt: credential.expiresAt)
        // 服务端 me 不回设备清单：registry 空、eligible 空，不冒充已核实设备。
        let registry = try DeviceRegistry(devices: [], retentionOrder: [])
        let membership = Membership(standard: standard, pro: pro, points: 0)
        let usage = DeviceSlotUsage(data: data, now: now, session: session, membership: membership)
        return VerifiedAccount(session: session,
                               membership: membership,
                               registry: registry,
                               serverDeviceID: credential.deviceID,
                               eligibleDeviceIDs: [],
                               signing: SigningLifecycle(verifiedExpiresAt: nil),
                               slotUsage: usage)
    }
}

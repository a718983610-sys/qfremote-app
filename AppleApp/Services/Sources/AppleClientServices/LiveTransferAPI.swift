import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// 设备间文件/剪贴板真服务（线 B，2026-12-13）。
///
/// 服务端现行真实契约（server/ext/server.js + files-core.js + webapp 实查）：
/// - POST /license/api/files/send {filename,toNode,fromNode,contentBase64}
///   → {ok:true,id,size,expiresAt}；业务拒绝 200 + {ok:false,code,msg}
///   （VALIDATION/TOO_LARGE/IO）。单文件上限默认 200MB（config 可调），
///   暂存默认 24h。fromNode 可空；与 toNode 相同即 VALIDATION。
/// - GET /license/api/files/inbox?node=<裸 nodeid>
///   → {ok:true,files:[brief],limits:{maxBytes,stageMs}}，仅 staged。
/// - GET /license/api/files/sent → {ok:true,files:[brief]}（无 limits，最近 30）。
/// - brief = {id,filename,size,fromNode,toNode,status,createdAt,expiresAt,
///   deliveredAt,downloadedAt}，时间均为毫秒 epoch，status ∈ staged/delivered/expired。
/// - GET /license/api/files/<id>/download → 二进制流；不存在/过期 404 JSON。
/// - POST /license/api/files/<id>/ack → {ok:true,id,status:"delivered"}，
///   回执后服务端删 blob，故下载≠ack，须用户确认已保存再 ack（与网页同口径）。
/// - 设备：GET /home/api/stats → {ok:true,devices:[{nodeid,name,os,group,
///   online,stale,…}]|null}（nodeid 已是裸 id）；缺 nodeid 时
///   GET /api/device/resolve?name= → {ok:true,nodeid,name,online}，
///   离线回 {ok:false,code:"OFFLINE",nodeid,…}（nodeid 仍可用，文件暂存待收），
///   同名回 AMBIGUOUS（不猜）、无此名 NOT_FOUND。未登录一律 401。
/// 鉴权与网页一致：Cookie 头串（ShortCredential.bearer）。
/// 类型名统一 Transfer 前缀，避免与线 A 设备类型重名。

public struct TransferDevice: Identifiable, Equatable, Sendable {
    /// 裸 nodeid（已去 node// 前缀）；stats 缺失且 resolve 失败时为空串（不可选为目标）。
    public let nodeID: String
    public let name: String
    public let os: String
    public let group: String
    public let online: Bool
    public let stale: Bool
    public var id: String { nodeID.isEmpty ? "name:\(name)" : nodeID }

    public init(nodeID: String, name: String, os: String, group: String, online: Bool, stale: Bool) {
        self.nodeID = nodeID; self.name = name; self.os = os
        self.group = group; self.online = online; self.stale = stale
    }
}

public struct TransferFileItem: Identifiable, Equatable, Sendable {
    public let id: String
    public let filename: String
    public let size: Int64
    public let fromNode: String
    public let toNode: String
    public let status: String
    public let createdAt: Date?
    public let expiresAt: Date?
    public let deliveredAt: Date?
    public let downloadedAt: Date?

    public init(id: String, filename: String, size: Int64, fromNode: String, toNode: String,
                status: String, createdAt: Date?, expiresAt: Date?,
                deliveredAt: Date?, downloadedAt: Date?) {
        self.id = id; self.filename = filename; self.size = size
        self.fromNode = fromNode; self.toNode = toNode; self.status = status
        self.createdAt = createdAt; self.expiresAt = expiresAt
        self.deliveredAt = deliveredAt; self.downloadedAt = downloadedAt
    }

    /// 跨设备剪贴板文件（qf-clipboard-<ts>.txt），与普通文件同通道。
    public var isClipboard: Bool { LiveTransferAPI.isClipboardFilename(filename) }

    // Keep a malformed optional time distinct from a genuinely absent legacy field.
    var invalidTimestamp = false
    public var statusText: String { recordState.rawValue }
}

public struct TransferLimits: Equatable, Sendable {
    public let maxBytes: Int64
    public let stageMs: Int64
    public init(maxBytes: Int64, stageMs: Int64) { self.maxBytes = maxBytes; self.stageMs = stageMs }
}

public struct TransferInboxResult: Equatable, Sendable {
    public let files: [TransferFileItem]
    public let limits: TransferLimits?
    public init(files: [TransferFileItem], limits: TransferLimits?) {
        self.files = files; self.limits = limits
    }
}

public struct TransferSendReceipt: Equatable, Sendable {
    public let id: String
    public let size: Int64
    public let expiresAt: Date?
    public init(id: String, size: Int64, expiresAt: Date?) {
        self.id = id; self.size = size; self.expiresAt = expiresAt
    }
}

public enum TransferAPIError: Error, Equatable {
    case unauthorized
    case missingTarget
    case sameNode
    case emptyContent
    case tooLarge(limit: Int64)
    case server(code: String, message: String)
    case invalidResponse

    public var userMessage: String {
        switch self {
        case .unauthorized: return "登录已过期，请重新登录后再试。"
        case .missingTarget: return "请选择要发送到的设备。"
        case .sameNode: return "目标设备与来源设备相同，请选择另一台设备。"
        case .emptyContent: return "文件内容为空。"
        case let .tooLarge(limit):
            return "文件超过单文件上限（\(limit / 1_048_576) MB），无法发送。"
        case let .server(_, message):
            return message.isEmpty ? "操作失败，请稍后再试。" : message
        case .invalidResponse: return "服务返回异常，请稍后再试。"
        }
    }
}

public struct LiveTransferAPI: Sendable {
    private let http: LiveHTTP
    public init(http: LiveHTTP = LiveHTTP()) { self.http = http }

    /// 服务端默认单文件上限（files-core limits()：config 未设时 200MB）。
    public static let defaultMaxBytes: Int64 = 200 * 1024 * 1024
    /// 本机来源标识：fromNode 只作展示/同机校验，iPhone 非 Mesh 节点，
    /// 用固定串让接收端显示「其他设备」而非误标「网页端」（空串口径）。
    public static let localFromNode = "iPhone"

    // MARK: - 设备（stats + resolve 最小实现）

    public func fetchDevices(cookie: String) async throws -> [TransferDevice] {
        let (data, response) = try await http.request("/home/api/stats", cookie: cookie)
        try Self.checkHTTP(response)
        var devices = try Self.mapStatsDevices(data: data)
        // stats 个别行缺 nodeid 时按名 resolve 兜底（与网页 fetchNodeMap 同序）；
        // resolve 失败/同名歧义不猜，保留空 nodeID 行由 UI 标不可选。
        for index in devices.indices where devices[index].nodeID.isEmpty && !devices[index].name.isEmpty {
            if let resolved = try? await resolveNodeID(cookie: cookie, name: devices[index].name) {
                let old = devices[index]
                devices[index] = TransferDevice(nodeID: resolved, name: old.name, os: old.os,
                                                group: old.group, online: old.online, stale: old.stale)
            }
        }
        return devices
    }

    public func resolveNodeID(cookie: String, name: String) async throws -> String {
        let path = "/api/device/resolve?name=" + Self.encodeComponent(name)
        let (data, response) = try await http.request(path, cookie: cookie, timeout: 10)
        try Self.checkHTTP(response)
        guard let nodeID = Self.mapResolveNodeID(data: data) else {
            throw TransferAPIError.server(code: "NOT_FOUND", message: "没有找到这个名称的设备。")
        }
        return nodeID
    }

    // MARK: - 文件发送 / 收件箱 / 已发送 / 下载 / ack

    public func send(cookie: String, filename: String, data: Data,
                     toNode: String, fromNode: String = LiveTransferAPI.localFromNode,
                     maxBytes: Int64 = LiveTransferAPI.defaultMaxBytes) async throws -> TransferSendReceipt {
        try Self.validateSend(byteCount: Int64(data.count), toNode: toNode,
                              fromNode: fromNode, maxBytes: maxBytes)
        let payload = Self.sendPayload(filename: filename, data: data, toNode: toNode, fromNode: fromNode)
        // 整文件 base64 一次性 POST：大文件给足超时（服务端 body/read 300s）。
        let (body, response) = try await http.request("/license/api/files/send", method: "POST",
                                                      cookie: cookie, json: payload, timeout: 300)
        try Self.checkHTTP(response)
        let receipt = try Self.mapSendReceipt(data: body)
        guard receipt.size == Int64(data.count) else { throw TransferAPIError.invalidResponse }
        return receipt
    }

    /// 剪贴板文字经同一 files/send 通道跨设备（qf-clipboard-<ts>.txt，UTF-8）。
    public func sendClipboardText(cookie: String, text: String, toNode: String,
                                  now: Date = Date()) async throws -> TransferSendReceipt {
        guard !text.isEmpty else { throw TransferAPIError.emptyContent }
        return try await send(cookie: cookie,
                              filename: Self.clipboardFilename(at: now),
                              data: Data(text.utf8), toNode: toNode)
    }

    public func inbox(cookie: String, node: String) async throws -> TransferInboxResult {
        let path = "/license/api/files/inbox?node=" + Self.encodeComponent(node)
        let (data, response) = try await http.request(path, cookie: cookie)
        try Self.checkHTTP(response)
        let result = try Self.mapInbox(data: data)
        guard !node.isEmpty, result.files.allSatisfy({ $0.toNode == node && $0.status == "staged" }) else {
            throw TransferAPIError.invalidResponse
        }
        return result
    }

    /// 汇总各设备收件箱（与网页 loadInboxList 同口径：逐 node 查询后合并去重）。
    public func inbox(cookie: String, nodes: [String]) async throws -> TransferInboxResult {
        guard !nodes.isEmpty, nodes.allSatisfy({ !$0.isEmpty }) else { throw TransferAPIError.missingTarget }
        var seen = Set<String>()
        var files: [TransferFileItem] = []
        var limits: TransferLimits?
        for node in nodes where !node.isEmpty {
            let result = try await inbox(cookie: cookie, node: node)
            if limits == nil { limits = result.limits }
            for file in result.files where seen.insert(file.id).inserted {
                files.append(file)
            }
        }
        files.sort { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
        return TransferInboxResult(files: files, limits: limits)
    }

    public func sent(cookie: String) async throws -> [TransferFileItem] {
        let (data, response) = try await http.request("/license/api/files/sent", cookie: cookie)
        try Self.checkHTTP(response)
        return try Self.mapInbox(data: data).files
    }

    /// 下载原始字节；ack 不在此自动做（须用户确认已保存后另行 ack）。
    public func download(cookie: String, id: String) async throws -> Data {
        let path = "/license/api/files/" + Self.encodeComponent(id) + "/download"
        let (data, response) = try await http.request(path, cookie: cookie, timeout: 300)
        if response.statusCode == 401 { throw TransferAPIError.unauthorized }
        guard response.statusCode == 200 else {
            // 404 等回 JSON {ok:false,code,msg}；解析不出按通用错误。
            if let obj = try? LiveHTTP.jsonObject(data), obj["ok"] as? Bool == false {
                throw Self.serverError(obj)
            }
            throw TransferAPIError.invalidResponse
        }
        // A login page or truncated response is not a completed download.
        guard response.mimeType?.lowercased() == "application/octet-stream",
              !data.isEmpty, response.expectedContentLength == Int64(data.count) else {
            throw TransferAPIError.invalidResponse
        }
        return data
    }

    @discardableResult
    public func ack(cookie: String, id: String) async throws -> String {
        let path = "/license/api/files/" + Self.encodeComponent(id) + "/ack"
        let (data, response) = try await http.request(path, method: "POST",
                                                      cookie: cookie, json: [:])
        try Self.checkHTTP(response)
        return try Self.mapAcknowledgement(data: data, expectedID: id)
    }

    static func mapAcknowledgement(data: Data, expectedID: String) throws -> String {
        let obj = try okObject(data)
        guard !expectedID.isEmpty, obj["id"] as? String == expectedID,
              let status = obj["status"] as? String, status == "delivered" else {
            throw TransferAPIError.invalidResponse
        }
        return status
    }

    // MARK: - 纯映射（可单测）

    public static func mapStatsDevices(data: Data) throws -> [TransferDevice] {
        let obj = try okObject(data)
        // null 表示节点图不可用；只有服务端明确返回 [] 才是已核实的空清单。
        guard let rows = obj["devices"] as? [[String: Any]] else { throw TransferAPIError.invalidResponse }
        return rows.map { row in
            TransferDevice(
                nodeID: LiveHTTP.bareNodeID(row["nodeid"] as? String ?? ""),
                name: row["name"] as? String ?? "",
                os: row["os"] as? String ?? "",
                group: row["group"] as? String ?? "",
                online: row["online"] as? Bool ?? false,
                stale: row["stale"] as? Bool ?? false)
        }
    }

    /// resolve 回包 → 裸 nodeid。ok 与 OFFLINE 都带可用 nodeid；
    /// AMBIGUOUS/NOT_FOUND/TIMEOUT 回 nil（同名不猜）。
    public static func mapResolveNodeID(data: Data) -> String? {
        guard let obj = try? LiveHTTP.jsonObject(data),
              let nodeID = obj["nodeid"] as? String, !nodeID.isEmpty else { return nil }
        if obj["ok"] as? Bool == true { return LiveHTTP.bareNodeID(nodeID) }
        if obj["code"] as? String == "OFFLINE" { return LiveHTTP.bareNodeID(nodeID) }
        return nil
    }

    public static func mapInbox(data: Data) throws -> TransferInboxResult {
        let obj = try okObject(data)
        guard let rows = obj["files"] as? [[String: Any]] else { throw TransferAPIError.invalidResponse }
        var ids = Set<String>()
        let files = try rows.map { row -> TransferFileItem in
            guard let item = mapFileItem(row), ids.insert(item.id).inserted,
                  !item.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  item.size > 0, !item.toNode.isEmpty, !item.status.isEmpty else {
                throw TransferAPIError.invalidResponse
            }
            return item
        }
        var limits: TransferLimits?
        if let raw = obj["limits"] as? [String: Any],
           let maxBytes = (raw["maxBytes"] as? NSNumber)?.int64Value {
            limits = TransferLimits(maxBytes: maxBytes,
                                    stageMs: (raw["stageMs"] as? NSNumber)?.int64Value ?? 0)
        }
        return TransferInboxResult(files: files, limits: limits)
    }

    public static func mapFileItem(_ row: [String: Any]) -> TransferFileItem? {
        guard let id = row["id"] as? String, !id.isEmpty else { return nil }
        var item = TransferFileItem(
            id: id,
            filename: row["filename"] as? String ?? "file",
            size: positiveInteger(row["size"]) ?? 0,
            fromNode: row["fromNode"] as? String ?? "",
            toNode: row["toNode"] as? String ?? "",
            status: row["status"] as? String ?? "",
            createdAt: recordDate(row["createdAt"]),
            expiresAt: recordDate(row["expiresAt"]),
            deliveredAt: recordDate(row["deliveredAt"]),
            downloadedAt: recordDate(row["downloadedAt"]))
        item.invalidTimestamp = ["deliveredAt", "downloadedAt"].contains { key in
            guard let value = row[key], !(value is NSNull) else { return false }
            return recordDate(value) == nil
        }
        return item
    }

    public static func mapSendReceipt(data: Data) throws -> TransferSendReceipt {
        let obj = try okObject(data)
        guard let id = obj["id"] as? String, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let size = try? JSONDecoder().decode(SendSize.self, from: data).size, size > 0 else {
            throw TransferAPIError.invalidResponse
        }
        return TransferSendReceipt(id: id,
                                   size: size,
                                   expiresAt: date(fromMs: obj["expiresAt"]))
    }

    public static func sendPayload(filename: String, data: Data,
                                   toNode: String, fromNode: String) -> [String: Any] {
        ["filename": sanitizedFilename(filename),
         "toNode": toNode,
         "fromNode": fromNode,
         "contentBase64": data.base64EncodedString()]
    }

    /// 与服务端 stage() 同口径：截 200 字、/ 与 \ 换 _、空回落 "file"。
    public static func sanitizedFilename(_ filename: String) -> String {
        let cleaned = String(filename.prefix(200))
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
        return cleaned.isEmpty ? "file" : cleaned
    }

    public static func validateSend(byteCount: Int64, toNode: String,
                                    fromNode: String, maxBytes: Int64) throws {
        if toNode.isEmpty { throw TransferAPIError.missingTarget }
        if !fromNode.isEmpty && toNode == fromNode { throw TransferAPIError.sameNode }
        if byteCount <= 0 { throw TransferAPIError.emptyContent }
        if byteCount > maxBytes { throw TransferAPIError.tooLarge(limit: maxBytes) }
    }

    public static func clipboardFilename(at date: Date) -> String {
        "qf-clipboard-\(Int64(date.timeIntervalSince1970)).txt"
    }

    public static func isClipboardFilename(_ filename: String) -> Bool {
        filename.hasPrefix("qf-clipboard-") && filename.hasSuffix(".txt")
    }

    /// 路径段/查询值百分号编码（只留 RFC3986 unreserved）。
    public static func encodeComponent(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    // MARK: - 内部

    private static func checkHTTP(_ response: HTTPURLResponse) throws {
        if response.statusCode == 401 { throw TransferAPIError.unauthorized }
        guard response.statusCode == 200 else { throw TransferAPIError.invalidResponse }
    }

    private struct Confirmation: Decodable { let ok: Bool }
    private struct SendSize: Decodable { let size: Int64 }

    private static func okObject(_ data: Data) throws -> [String: Any] {
        // JSONSerialization bridges numeric 1 to Bool on Apple. Require a JSON Boolean.
        guard let result = try? JSONDecoder().decode(Confirmation.self, from: data),
              let obj = try? LiveHTTP.jsonObject(data) else {
            throw TransferAPIError.invalidResponse
        }
        guard result.ok else { throw serverError(obj) }
        return obj
    }

    private static func serverError(_ obj: [String: Any]) -> TransferAPIError {
        TransferAPIError.server(code: obj["code"] as? String ?? "",
                                message: obj["msg"] as? String ?? "")
    }

    private static func date(fromMs value: Any?) -> Date? {
        guard let ms = (value as? NSNumber)?.doubleValue, ms > 0 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }
}

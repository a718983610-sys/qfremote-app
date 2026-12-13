import Foundation

/// 注册与购钥真契约（2026-12-13 线 C，与网页 Views.register / Views.purchase 同口径）。
/// - 注册 POST /api/register JSON{username,password,password2}
///   回 {ok,trialActivated,msg,accountCreated}。
/// - 建单 POST /license/api/pay/orders {plan,method:wechat|alipay}（Cookie 登录态）
///   回 {ok,order,pay,reused}；pay 含 cardUrl/otherCardUrl 二维码图路径。
/// - 订单列表 GET /license/api/pay/orders 回 {ok,orders:[order]}。
/// - 继续支付/切换方式 POST /license/api/pay/orders/<id>/continue {method?} 回 {ok,pay}。
/// - 提交凭证 POST /license/api/pay/orders/<id>/submit {orderNo,imageBase64} 回 {ok,order}。
/// order 字段以 orders-core view() 为准：id/plan/planName/amount/method/status/
/// statusText/remainingSec/canContinue/canSubmit/canCancel/canDelete/orderNo/keyStr。
/// 纯映射（map* / validate*）可单测；网络方法只做组装与状态码收口。

public enum PayMethod: String, CaseIterable, Equatable, Sendable {
    case wechat, alipay
    public var displayName: String { self == .wechat ? "微信支付" : "支付宝" }
    /// 服务端/旧数据未知值一律回落微信（与网页 safePayMethod 同口径）。
    public static func normalized(_ raw: String?) -> PayMethod { raw == "alipay" ? .alipay : .wechat }
}

public struct PayPlan: Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let priceText: String
    public let detail: String
    public let isPro: Bool
    public init(id: String, name: String, priceText: String, detail: String, isPro: Bool) {
        self.id = id; self.name = name; self.priceText = priceText; self.detail = detail; self.isPro = isPro
    }
    /// 与网页 PLANS / 服务端 LIC_PLANS 同表：普通 d1¥2/d7¥6/d30¥9.9/permanent¥18，
    /// Pro pro1¥2/pro7¥6/pro30¥18（不售永久 Pro）。
    public static let catalog: [PayPlan] = [
        PayPlan(id: "d1", name: "1 日套餐", priceText: "2", detail: "自激活起 24 小时有效", isPro: false),
        PayPlan(id: "d7", name: "7 日套餐", priceText: "6", detail: "自激活起 168 小时有效", isPro: false),
        PayPlan(id: "d30", name: "30 日套餐", priceText: "9.9", detail: "自激活起 720 小时有效", isPro: false),
        PayPlan(id: "permanent", name: "永久套餐", priceText: "18", detail: "一次购买，终生免费更新", isPro: false),
        PayPlan(id: "pro1", name: "Pro 1 日", priceText: "2", detail: "Pro 设备名额不限，自生效起 24 小时", isPro: true),
        PayPlan(id: "pro7", name: "Pro 7 日", priceText: "6", detail: "Pro 设备名额不限，自生效起 168 小时", isPro: true),
        PayPlan(id: "pro30", name: "Pro 30 日", priceText: "18", detail: "Pro 设备名额不限，自生效起 720 小时；不售永久 Pro", isPro: true),
    ]
    public static func plan(id: String) -> PayPlan? { catalog.first { $0.id == id } }
}

public struct PayOrder: Equatable, Identifiable, Sendable {
    public let id: String
    public let plan: String
    public let planName: String
    public let amountText: String
    public let method: PayMethod
    public let status: String
    public let statusText: String
    public let remainingSec: Int?
    public let canContinue: Bool
    public let canSubmit: Bool
    public let orderNo: String?
    /// 一审通过后服务端下发的本单密钥原文（仅本人订单）；无则 nil，不编造。
    public let keyString: String?
    public var isPendingPay: Bool { status == "pending_pay" }
    public var isReviewing: Bool { status == "reviewing" }
}

public struct PayInfo: Equatable, Sendable {
    public let orderID: String
    public let plan: String
    public let planName: String
    public let amountText: String
    public let method: PayMethod
    /// 二维码收款图路径（服务端 cardUrl，形如 /license/pay-cards/pay-wechat-9.9.png）。
    public let cardPath: String
    public let otherCardPath: String?
    public let remainingSec: Int?
    public let status: String
}

public struct CreatedOrder: Equatable, Sendable {
    public let order: PayOrder
    public let pay: PayInfo?
    public let reused: Bool
    public init(order: PayOrder, pay: PayInfo?, reused: Bool) {
        self.order = order; self.pay = pay; self.reused = reused
    }
}

public enum RegisterOutcome: Equatable, Sendable {
    /// ok && trialActivated：注册成功且 3 天试用已开通。
    case trialActivated
    /// accountCreated || ok（试用未确认）：账号已创建，禁止重复注册。
    case createdUnconfirmed
    /// 服务端明确拒绝，带其 msg。
    case rejected(String)
    /// 网络中断/回包不可解析：结果未确认，账号可能已创建，禁止重复注册。
    case unknown

    public var message: String {
        switch self {
        case .trialActivated: return "注册成功，已开通 3 天免费试用，请登录。"
        case .createdUnconfirmed: return "账号已创建，试用权益尚未确认。请勿重复注册，请联系官方客服核对。"
        case .rejected(let msg): return msg
        case .unknown: return "网络中断，注册结果未确认：账号可能已创建，请先返回登录试一次，不要重复注册。"
        }
    }
    /// 结果已落定为「账号已存在」时禁用再次注册按钮（与网页同口径）。
    public var blocksRetry: Bool {
        switch self { case .trialActivated, .createdUnconfirmed: return true; case .rejected, .unknown: return false }
    }
}

public enum AccountActionError: Error, Equatable, Sendable {
    case notSignedIn
    case sessionExpired
    case server(String)
    case invalidResponse

    public var message: String {
        switch self {
        case .notSignedIn: return "购买前请先登录，登录后订单会绑定到您的账号再付款。没有账号可以先注册（注册即开通 3 天免费试用）。未登录直接付款无法绑定订单，请勿付款。"
        case .sessionExpired: return "登录状态已失效，请重新登录后再购买。"
        case .server(let msg): return msg
        case .invalidResponse: return "服务回包无法确认，请稍后再试；不要重复付款。"
        }
    }
}

public struct LiveAccountActionsAPI: Sendable {
    public let http: LiveHTTP
    public init(http: LiveHTTP = LiveHTTP()) { self.http = http }

    // MARK: - 纯校验（与网页 Views.register / 提交凭证同文案）

    /// 返回首个校验错误文案；nil 表示可提交。账号 8–32 位字母+数字组合。
    public static func validateRegistration(username: String, password: String,
                                            password2: String, agreed: Bool) -> String? {
        let u = username.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasLetter = u.contains { $0.isASCII && $0.isLetter }
        let hasDigit = u.contains { $0.isASCII && $0.isNumber }
        let allAlnum = u.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
        guard (8...32).contains(u.count), hasLetter, hasDigit, allAlnum else {
            return "账号需为 8 至 32 位字母与数字组合。"
        }
        guard (8...64).contains(password.count) else { return "密码须为 8 至 64 位。" }
        guard password == password2 else { return "两次输入的密码不一致。" }
        guard agreed else { return "请先阅读并同意《用户协议》与《隐私说明》。" }
        return nil
    }

    /// 提交凭证本地校验：订单号 6–64 位（服务端同口径）、截图必填且 ≤12 MB。
    public static func validateProof(orderNo: String, imageByteCount: Int?) -> String? {
        let ono = orderNo.trimmingCharacters(in: .whitespacesAndNewlines)
        if ono.isEmpty { return "请填写订单号。" }
        guard (6...64).contains(ono.count) else { return "请填写账单详情截图中的完整订单号。" }
        guard let bytes = imageByteCount, bytes > 0 else { return "请选择账单详情截图。" }
        guard bytes <= 12 * 1024 * 1024 else { return "截图文件过大，请上传不超过 12 MB 的 JPG 或 PNG 图片。" }
        return nil
    }

    // MARK: - 纯映射

    public static func mapRegister(data: Data) -> RegisterOutcome {
        guard let root = try? LiveHTTP.jsonObject(data) else { return .unknown }
        let ok = root["ok"] as? Bool == true
        if ok, root["trialActivated"] as? Bool == true { return .trialActivated }
        if ok || root["accountCreated"] as? Bool == true { return .createdUnconfirmed }
        if let msg = root["msg"] as? String, !msg.isEmpty { return .rejected(msg) }
        return .unknown
    }

    /// 金额文本：9.9 不写 9.90，整数不带小数（与网页 fmtAmt 同口径）；非法回落 nil。
    public static func amountText(_ raw: Any?) -> String? {
        if let n = raw as? NSNumber {
            let v = n.doubleValue
            guard v.isFinite, v >= 0 else { return nil }
            if v == v.rounded() { return String(Int(v)) }
            var s = String(format: "%.2f", v)
            while s.hasSuffix("0") { s.removeLast() }
            if s.hasSuffix(".") { s.removeLast() }
            return s
        }
        if let s = raw as? String, !s.isEmpty,
           s.allSatisfy({ $0.isNumber || $0 == "." }), Double(s) != nil { return s }
        return nil
    }

    /// 状态文案：服务端 statusText 优先；缺失按状态码映射，未知不露英文码。
    public static func statusText(status: String, serverText: String?) -> String {
        if let serverText, !serverText.isEmpty { return serverText }
        switch status {
        case "pending_pay": return "待支付"
        case "reviewing": return "审核中"
        case "completed": return "已完成"
        case "rejected": return "审核未通过"
        case "cancelled": return "已取消"
        case "expired": return "已过期"
        default: return "状态确认中"
        }
    }

    public static func mapOrder(_ dict: [String: Any]) -> PayOrder? {
        guard let id = dict["id"] as? String, !id.isEmpty else { return nil }
        let plan = dict["plan"] as? String ?? ""
        let status = dict["status"] as? String ?? ""
        return PayOrder(
            id: id,
            plan: plan,
            planName: (dict["planName"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? PayPlan.plan(id: plan)?.name ?? "套餐",
            amountText: amountText(dict["amount"]) ?? PayPlan.plan(id: plan)?.priceText ?? "—",
            method: .normalized(dict["method"] as? String),
            status: status,
            statusText: statusText(status: status, serverText: dict["statusText"] as? String),
            remainingSec: (dict["remainingSec"] as? NSNumber)?.intValue,
            canContinue: dict["canContinue"] as? Bool ?? (status == "pending_pay"),
            canSubmit: dict["canSubmit"] as? Bool ?? (status == "pending_pay"),
            orderNo: (dict["orderNo"] as? String).flatMap { $0.isEmpty ? nil : $0 },
            keyString: (dict["keyStr"] as? String).flatMap { $0.isEmpty ? nil : $0 })
    }

    /// 收款图回落路径（服务端未给 cardUrl 时，与网页 payCardUrl 同口径）。
    public static func fallbackCardPath(method: PayMethod, amountText: String) -> String {
        "/license/pay-cards/pay-\(method.rawValue)-\(amountText).png"
    }

    public static func mapPay(_ dict: [String: Any]) -> PayInfo? {
        guard let orderID = dict["orderId"] as? String, !orderID.isEmpty else { return nil }
        let plan = dict["plan"] as? String ?? ""
        let method = PayMethod.normalized(dict["method"] as? String)
        let amount = amountText(dict["amount"]) ?? PayPlan.plan(id: plan)?.priceText ?? "—"
        let card = (dict["cardUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? fallbackCardPath(method: method, amountText: amount)
        return PayInfo(
            orderID: orderID, plan: plan,
            planName: (dict["planName"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? PayPlan.plan(id: plan)?.name ?? "套餐",
            amountText: amount, method: method, cardPath: card,
            otherCardPath: (dict["otherCardUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 },
            remainingSec: (dict["remainingSec"] as? NSNumber)?.intValue,
            status: dict["status"] as? String ?? "pending_pay")
    }

    private static func serverError(_ root: [String: Any], fallback: String) -> AccountActionError {
        if let msg = root["msg"] as? String, !msg.isEmpty { return .server(msg) }
        return .server(fallback)
    }

    public static func mapCreateOrder(data: Data, statusCode: Int) throws -> CreatedOrder {
        if statusCode == 401 || statusCode == 403 { throw AccountActionError.sessionExpired }
        guard let root = try? LiveHTTP.jsonObject(data) else { throw AccountActionError.invalidResponse }
        guard root["ok"] as? Bool == true,
              let orderDict = root["order"] as? [String: Any],
              let order = mapOrder(orderDict) else {
            throw serverError(root, fallback: "订单创建未成功，请稍后再试。")
        }
        return CreatedOrder(order: order,
                            pay: (root["pay"] as? [String: Any]).flatMap(mapPay),
                            reused: root["reused"] as? Bool ?? false)
    }

    public static func mapOrderList(data: Data, statusCode: Int) throws -> [PayOrder] {
        if statusCode == 401 || statusCode == 403 { throw AccountActionError.sessionExpired }
        guard let root = try? LiveHTTP.jsonObject(data) else { throw AccountActionError.invalidResponse }
        guard root["ok"] as? Bool == true, let rows = root["orders"] as? [[String: Any]] else {
            throw serverError(root, fallback: "订单暂时无法加载，请稍后重新加载。")
        }
        return rows.compactMap(mapOrder)
    }

    public static func mapContinue(data: Data, statusCode: Int) throws -> PayInfo {
        if statusCode == 401 || statusCode == 403 { throw AccountActionError.sessionExpired }
        guard let root = try? LiveHTTP.jsonObject(data) else { throw AccountActionError.invalidResponse }
        guard root["ok"] as? Bool == true,
              let payDict = root["pay"] as? [String: Any],
              let pay = mapPay(payDict) else {
            throw serverError(root, fallback: "继续支付失败，请稍后再试。")
        }
        return pay
    }

    public static func mapSubmit(data: Data, statusCode: Int) throws -> PayOrder {
        if statusCode == 401 || statusCode == 403 { throw AccountActionError.sessionExpired }
        guard let root = try? LiveHTTP.jsonObject(data) else { throw AccountActionError.invalidResponse }
        guard root["ok"] as? Bool == true,
              let orderDict = root["order"] as? [String: Any],
              let order = mapOrder(orderDict) else {
            throw serverError(root, fallback: "提交失败，请稍后再试。")
        }
        return order
    }

    /// 收款图绝对 URL：只认同源 https 路径，外站/协议相对一律拒绝（不加载陌生图）。
    public func cardURL(path: String) -> URL? {
        guard path.hasPrefix("/"), !path.hasPrefix("//") else { return nil }
        return URL(string: path, relativeTo: http.baseURL)?.absoluteURL
    }

    // MARK: - 网络（未登录购钥在发请求前拦截，绝不建单）

    public func register(username: String, password: String) async -> RegisterOutcome {
        let u = username.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let (data, _) = try await http.request(
                "/api/register", method: "POST",
                json: ["username": u, "password": password, "password2": password])
            return Self.mapRegister(data: data)
        } catch {
            return .unknown
        }
    }

    private func requireCookie(_ cookie: String?) throws -> String {
        guard let cookie, !cookie.isEmpty else { throw AccountActionError.notSignedIn }
        return cookie
    }

    public func createOrder(cookie: String?, planID: String, method: PayMethod) async throws -> CreatedOrder {
        let cookie = try requireCookie(cookie)
        guard PayPlan.plan(id: planID) != nil else { throw AccountActionError.server("套餐不正确。") }
        let (data, http) = try await http.request(
            "/license/api/pay/orders", method: "POST", cookie: cookie,
            json: ["plan": planID, "method": method.rawValue])
        return try Self.mapCreateOrder(data: data, statusCode: http.statusCode)
    }

    public func listOrders(cookie: String?) async throws -> [PayOrder] {
        let cookie = try requireCookie(cookie)
        let (data, http) = try await http.request("/license/api/pay/orders", cookie: cookie)
        return try Self.mapOrderList(data: data, statusCode: http.statusCode)
    }

    /// method 为 nil 表示沿用原方式只取支付数据（继续支付）；给值即切换方式。
    public func continuePay(cookie: String?, orderID: String, method: PayMethod?) async throws -> PayInfo {
        let cookie = try requireCookie(cookie)
        let path = "/license/api/pay/orders/\(orderID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? orderID)/continue"
        let (data, http) = try await http.request(
            path, method: "POST", cookie: cookie,
            json: method.map { ["method": $0.rawValue] } ?? [:])
        return try Self.mapContinue(data: data, statusCode: http.statusCode)
    }

    public func submitProof(cookie: String?, orderID: String, orderNo: String,
                            imageBase64: String) async throws -> PayOrder {
        let cookie = try requireCookie(cookie)
        let path = "/license/api/pay/orders/\(orderID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? orderID)/submit"
        let (data, http) = try await http.request(
            path, method: "POST", cookie: cookie,
            json: ["orderNo": orderNo.trimmingCharacters(in: .whitespacesAndNewlines),
                   "imageBase64": imageBase64], timeout: 60)
        return try Self.mapSubmit(data: data, statusCode: http.statusCode)
    }
}

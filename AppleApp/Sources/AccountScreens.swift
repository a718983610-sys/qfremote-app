import SwiftUI
import SafariServices
import PhotosUI
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AccountPresentation: ObservableObject {
    @Published private(set) var account: VerifiedAccount?
    @Published private(set) var status = ""
    @Published private(set) var busy = false
    let coordinator: AccountCoordinator
    let actions = LiveAccountActionsAPI()
    var configured: Bool { coordinator.canAuthenticate }
    /// 购钥 Cookie 登录态：未登录为 nil，购钥接口据此在发请求前拦截、绝不建单。
    var sessionCookie: String? {
        guard account != nil else { return nil }
        return coordinator.currentCredential()?.bearer
    }

    init(coordinator: AccountCoordinator) { self.coordinator = coordinator }

    func signIn(_ username: String, _ password: String) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await coordinator.signIn(username: username, password: password)
            status = ""
        } catch {
            status = "登录未完成。请确认服务可用后再试。"
        }
        account = coordinator.account
    }

    func refresh() async {
        guard configured, !busy else { return }
        busy = true
        account = nil
        defer { busy = false }
        do { try await coordinator.revalidate(); status = "" }
        catch { status = "未能重新验证账号状态；不会使用旧授权。" }
        account = coordinator.account
    }

    func signOut() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        account = nil
        do { try await coordinator.signOut(); status = "已清除本机会话。" }
        catch { status = "登出未获完整确认，当前不再授权；请重新检查本机和服务端会话。" }
    }

    func register(username: String, password: String) async -> RegisterOutcome {
        await actions.register(username: username, password: password)
    }
}

struct AccountPanel: View {
    @EnvironmentObject var model: AccountPresentation
    @State private var username = ""
    @State private var password = ""
    @State private var website = false
    @State private var showRegister = false
    @State private var webDestination: AccountWebDestination?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.account != nil {
                Button("退出登录") { Task { await model.signOut() } }.disabled(model.busy)
            } else if model.configured {
                if showRegister {
                    RegisterPanel(prefill: $username) { showRegister = false }
                } else {
                    TextField("账号", text: $username).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("密码", text: $password).textContentType(.password)
                    Button("登录") {
                        let entered = password
                        password = ""
                        Task { await model.signIn(username, entered) }
                    }.disabled(model.busy || username.isEmpty || password.isEmpty)
                    Button("注册新账号（注册即开通 3 天免费试用）") { showRegister = true }
                }
            } else {
                Text("这个版本还不能验证账号，因此不会要求你输入密码。").font(.footnote)
            }
            ForEach(AccountWebDestination.allCases) { destination in
                Button(destination.title) {
                    password = ""
                    webDestination = destination
                }
            }
            Text("这些操作在 QFRemote 官方网页完成。购买前，网页可能要求另行登录；App 不会把密码发给网页。")
                .font(.footnote)
            if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
            Divider()
            PurchasePanel()
            Divider()
            Button("打开 QFRemote 官网") { website = true }
                .font(.footnote)
            Text("官网仅作次级入口（协议正文、找回与客服）；注册与购买均可在本页完成。")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .sheet(isPresented: $website, onDismiss: { Task { await model.refresh() } }) {
            if let url = URL(string: "https://qfremote.top") { OfficialSafari(url: url) }
        }
        .sheet(item: $webDestination, onDismiss: {
            if model.account != nil { Task { await model.refresh() } }
        }) { destination in
            if let url = destination.url {
                OfficialSafari(url: url)
            } else {
                Text("暂时无法打开官方网页。")
            }
        }
    }
}

/// 原生注册页：校验与网页 Views.register 同口径；结果文案诚实区分
/// 试用已开通 / 账号已创建待核对 / 明确拒绝 / 网络未确认，后两类禁止重复注册。
private struct RegisterPanel: View {
    @EnvironmentObject var model: AccountPresentation
    @Binding var prefill: String
    var onBack: () -> Void
    @State private var username = ""
    @State private var password = ""
    @State private var password2 = ""
    @State private var agreed = false
    @State private var busy = false
    @State private var message = ""
    @State private var blocksRetry = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("注册新账号").font(.headline)
            Text("注册成功后自动开通 3 天免费试用（自注册时刻起满 72 小时）。账号注册后不可更改，请谨慎填写。")
                .font(.footnote).foregroundStyle(.secondary)
            TextField("账号（8 至 32 位字母与数字组合）", text: $username)
                .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("设置密码（8 至 64 位）", text: $password).textContentType(.newPassword)
            SecureField("确认密码", text: $password2).textContentType(.newPassword)
            Toggle("我已阅读并同意《用户协议》与《隐私说明》", isOn: $agreed)
                .font(.footnote)
            if !message.isEmpty { Text(message).font(.footnote) }
            Button(busy ? "注册中…" : "注册并开通试用") {
                if let error = LiveAccountActionsAPI.validateRegistration(
                    username: username, password: password, password2: password2, agreed: agreed) {
                    message = error
                    return
                }
                busy = true
                let name = username.trimmingCharacters(in: .whitespacesAndNewlines)
                let entered = password
                Task {
                    let outcome = await model.register(username: name, password: entered)
                    busy = false
                    message = outcome.message
                    blocksRetry = outcome.blocksRetry
                    if outcome == .trialActivated {
                        prefill = name
                        password = ""; password2 = ""
                    }
                }
            }.disabled(busy || blocksRetry)
            Button("已有账号？返回登录") { onBack() }.disabled(busy)
            Text("同一设备与同一网络地址只能注册一个账号。如提示已注册，请使用原账号登录，或通过申诉处理。")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// 原生购钥页：套餐列表、支付方式、建单、付款二维码、提交订单号/截图、订单列表。
/// 未登录只提示先登录（不建单、不展示可付款二维码）；与网页 Views.purchase 同口径。
struct PurchasePanel: View {
    @EnvironmentObject var model: AccountPresentation
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var selectedPlan = "d30"
    @State private var method: PayMethod = .wechat
    @State private var busy = false
    @State private var message = ""
    @State private var current: CreatedOrder?
    @State private var orders: [PayOrder] = []
    @State private var ordersLoaded = false
    @State private var orderNo = ""
    @State private var shotItem: PhotosPickerItem?
    @State private var shotData: Data?
    @State private var shotName = ""

    private var signedIn: Bool { model.account != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("购买密钥").font(.headline)
            Text("普通会员合同名额为 2 台电脑和合计 2 台移动设备（Android、iPhone、iPad）；Pro 会员设备名额不限，过期降级为普通名额。2000 积分可兑换 7 天 Pro。购买付费密钥后同时开通网页版。付款后提交账单截图等待审核。")
                .font(.footnote).foregroundStyle(.secondary)
            if !signedIn {
                Text(AccountActionError.notSignedIn.message).font(.footnote)
            }
            ForEach(PayPlan.catalog) { plan in
                Button {
                    selectedPlan = plan.id
                    if !signedIn { message = AccountActionError.notSignedIn.message }
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: selectedPlan == plan.id ? "largecircle.fill.circle" : "circle")
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(plan.name) · ¥\(plan.priceText)")
                            Text(plan.detail).font(.footnote).foregroundStyle(.secondary)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 6)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selectedPlan == plan.id ? .isSelected : [])
            }
            Group {
                if dynamicTypeSize.isAccessibilitySize {
                    Picker("支付方式", selection: $method) {
                        ForEach(PayMethod.allCases, id: \.self) { Text($0.displayName).tag($0) }
                    }
                    .pickerStyle(.menu)
                } else {
                    Picker("支付方式", selection: $method) {
                        ForEach(PayMethod.allCases, id: \.self) { Text($0.displayName).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
            }
            .onChange(of: method) { newMethod in
                // 已建单后切换方式走 continue 沿用原订单（与网页同口径）。
                guard signedIn, let order = current?.order, order.isPendingPay else { return }
                Task { await switchMethod(orderID: order.id, to: newMethod) }
            }
            Button(busy ? "处理中…" : "创建订单并付款") {
                guard signedIn else { message = AccountActionError.notSignedIn.message; return }
                Task { await createOrder() }
            }.disabled(busy)
            if !message.isEmpty { Text(message).font(.footnote) }
            if let current { orderCard(current) }
            if signedIn {
                Divider()
                HStack {
                    Text("我的订单").font(.subheadline.bold())
                    Spacer()
                    Button("刷新") { Task { await loadOrders() } }.disabled(busy)
                }
                Text("待支付订单可在 15 分钟内继续支付，超时自动取消。")
                    .font(.footnote).foregroundStyle(.secondary)
                if ordersLoaded && orders.isEmpty {
                    Text("暂无订单。").font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(orders) { order in orderRow(order) }
            }
        }
        .task { if signedIn && !ordersLoaded { await loadOrders() } }
        .onChange(of: shotItem) { item in
            guard let item else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    shotData = Self.normalizedShot(data)
                    shotName = shotData == nil ? "截图格式不支持，请选择 JPG 或 PNG 图片。" : "已选择截图（\((shotData!.count + 1023) / 1024) KB）"
                } else {
                    shotData = nil
                    shotName = "截图读取失败，请重新选择。"
                }
            }
        }
    }

    @ViewBuilder private func orderCard(_ created: CreatedOrder) -> some View {
        let order = created.order
        VStack(alignment: .leading, spacing: 8) {
            Text("本站订单：\(order.id)").font(.footnote)
            Text("\(order.planName) · ¥\(order.amountText) · \(order.statusText)")
            if order.isReviewing {
                Text("已提交，正在核对。确认到账并发放密钥后，可在「我的订单」查看状态。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if order.isPendingPay {
                if let remaining = created.pay?.remainingSec ?? order.remainingSec, remaining <= 0 {
                    Text("该订单已过期，二维码与提交已停用。请重新创建订单，不要再扫码付款。")
                        .font(.footnote)
                } else {
                    if let remaining = created.pay?.remainingSec ?? order.remainingSec {
                        Text("剩余支付时间：\(remaining / 60) 分 \(remaining % 60) 秒")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Text("请用\(method.displayName)扫码付款 ¥\(order.amountText)，金额已由收款码锁定，无需修改。")
                        .font(.footnote)
                    if let pay = created.pay, let url = model.actions.cardURL(path: pay.cardPath) {
                        AsyncImage(url: url) { phase in
                            switch phase {
                            case .success(let image):
                                image.resizable().scaledToFit()
                            case .failure:
                                Text("收款码加载失败，请刷新订单或稍后再试；不要向陌生二维码付款。")
                                    .font(.footnote)
                            default:
                                ProgressView()
                            }
                        }
                        .frame(maxWidth: 260)
                        .accessibilityLabel("\(method.displayName)收款二维码，金额 ¥\(order.amountText)")
                    } else {
                        Text("收款码暂不可用，请稍后在「我的订单」继续支付。").font(.footnote)
                    }
                    TextField("付款订单号（账单详情中的完整订单号）", text: $orderNo)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    PhotosPicker(selection: $shotItem, matching: .images) {
                        Text(shotData == nil ? "选择账单详情截图" : "重新选择截图")
                    }
                    if !shotName.isEmpty { Text(shotName).font(.footnote).foregroundStyle(.secondary) }
                    Button("提交审核") { Task { await submitProof(orderID: order.id) } }
                        .disabled(busy)
                }
            } else {
                Text("该订单当前状态：\(order.statusText)，请在「我的订单」查看最新进度。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.08))
        .cornerRadius(10)
    }

    @ViewBuilder private func orderRow(_ order: PayOrder) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("\(order.planName) · ¥\(order.amountText)").fixedSize()
                    Spacer(minLength: 12)
                    Text(order.statusText).foregroundStyle(.secondary).fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(order.planName) · ¥\(order.amountText)")
                    Text(order.statusText).foregroundStyle(.secondary)
                }
            }
            Text("订单 \(order.id) · \(order.method.displayName)")
                .font(.footnote).foregroundStyle(.secondary)
            if let key = order.keyString {
                VStack(alignment: .leading, spacing: 6) {
                    Text("密钥：\(key)")
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("复制") { UIPasteboard.general.string = key }.font(.footnote)
                }
            }
            if order.canContinue && order.isPendingPay {
                Button("继续支付") { Task { await continueOrder(order) } }
                    .font(.footnote).disabled(busy)
            }
        }
    }

    private func createOrder() async {
        busy = true; defer { busy = false }
        do {
            let created = try await model.actions.createOrder(
                cookie: model.sessionCookie, planID: selectedPlan, method: method)
            current = created
            method = created.pay?.method ?? created.order.method
            message = created.reused ? "已沿用未过期的待支付订单，请勿重复付款。" : ""
            await loadOrders()
        } catch let error as AccountActionError {
            message = error.message
        } catch {
            message = "订单创建未成功，请稍后再试。"
        }
    }

    private func switchMethod(orderID: String, to newMethod: PayMethod) async {
        busy = true; defer { busy = false }
        do {
            let pay = try await model.actions.continuePay(
                cookie: model.sessionCookie, orderID: orderID, method: newMethod)
            if let existing = current {
                current = CreatedOrder(order: existing.order, pay: pay, reused: existing.reused)
            }
            message = ""
        } catch let error as AccountActionError {
            message = error.message
        } catch {
            message = "切换支付方式失败，请稍后再试。"
        }
    }

    private func continueOrder(_ order: PayOrder) async {
        busy = true; defer { busy = false }
        do {
            let pay = try await model.actions.continuePay(
                cookie: model.sessionCookie, orderID: order.id, method: nil)
            current = CreatedOrder(order: order, pay: pay, reused: true)
            selectedPlan = order.plan
            method = pay.method
            message = ""
        } catch let error as AccountActionError {
            message = error.message
        } catch {
            message = "继续支付失败，请稍后再试。"
        }
    }

    private func submitProof(orderID: String) async {
        if let error = LiveAccountActionsAPI.validateProof(
            orderNo: orderNo, imageByteCount: shotData?.count) {
            message = error
            return
        }
        guard let shotData else { message = "请选择账单详情截图。"; return }
        busy = true; defer { busy = false }
        let mime = shotData.starts(with: [0x89, 0x50]) ? "image/png" : "image/jpeg"
        let base64 = "data:\(mime);base64," + shotData.base64EncodedString()
        do {
            let order = try await model.actions.submitProof(
                cookie: model.sessionCookie, orderID: orderID, orderNo: orderNo, imageBase64: base64)
            if let existing = current {
                current = CreatedOrder(order: order, pay: existing.pay, reused: existing.reused)
            }
            message = "已提交，正在审核。"
            orderNo = ""; shotItem = nil; self.shotData = nil; shotName = ""
            await loadOrders()
        } catch let error as AccountActionError {
            message = error.message
        } catch {
            message = "提交失败，请稍后再试。"
        }
    }

    private func loadOrders() async {
        do {
            orders = try await model.actions.listOrders(cookie: model.sessionCookie)
            ordersLoaded = true
        } catch let error as AccountActionError {
            if error != .notSignedIn { message = error.message }
        } catch {
            message = "订单暂时无法加载，请稍后重新加载。"
        }
    }

    /// 服务端只收 JPG/PNG：原样保留两类，其余（如 HEIC）转 JPEG。
    private static func normalizedShot(_ data: Data) -> Data? {
        if data.starts(with: [0xFF, 0xD8, 0xFF]) || data.starts(with: [0x89, 0x50, 0x4E, 0x47]) {
            return data
        }
        guard let image = UIImage(data: data) else { return nil }
        return image.jpegData(compressionQuality: 0.85)
    }
}

private struct OfficialSafari: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

struct DeviceEntitlementPanel: View {
    @EnvironmentObject var model: AccountPresentation
    var body: some View {
        if let account = model.account {
            let now = Date()
            VStack(alignment: .leading, spacing: 10) {
                Text("电脑：\(account.quota(pool: .computer, at: now).machineDescription)")
                Text("移动共享：\(account.quota(pool: .mobile, at: now).machineDescription)")
                ForEach(account.reconciledDevices(at: now).devices, id: \.id) { device in
                    Label(device.platform.rawValue, systemImage: device.access == .active ? "circle" : "pause.circle")
                        .accessibilityValue(device.access == .active ? "有效" : "访问暂停或不可用")
                }
            }
        } else {
            Text("没有已核实的设备清单。普通：电脑 2 台、移动 2 台（Android/iPhone/iPad 共用）；Pro：UNLIMITED。")
        }
    }
}

struct LifecyclePanel: View {
    @EnvironmentObject var model: AccountPresentation
    var body: some View {
        if let account = model.account {
            let now = Date()
            let tier = account.membership.effectiveTier(at: now)
            let signing = account.signing.assessed(at: now)
            Text(tier == .pro ? "会员：Pro" : tier == .standard ? "会员：普通" : "会员：无有效权益")
            if signing.expectedCanLaunch == false {
                Text("签名状态不可用，请查看 AltStore 续签指引；会员计时不变。")
            } else if let expiry = signing.expiresAt {
                Text("签名到期：\(expiry.formatted())")
            } else { Text("签名状态：未核验") }
        } else {
            Text("会员：未核验；签名：未核验。两套有效期独立。")
        }
    }
}

/// 普通与 Pro 权益对比（四端口径，与网页/Windows/Android 定稿文案一致）；
/// 购买在下方原生购钥区完成，不再跳官网。
struct MembershipComparisonPanel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("普通与 Pro 权益对比").font(.headline)
            Text("普通会员：¥2／1天、¥6／7天、¥9.9／30天、¥18／永久。普通会员可绑定 2 台电脑和合计 2 台移动设备（含 Android、iPhone、iPad）。")
            Text("Pro 会员：1 天 ¥2、7 天 ¥6、30 天 ¥18（Pro 升级费用），不出售永久 Pro。Pro 的设备绑定名额不限，不代表无限并发或资源。过期超额设备暂停，不删除；续费后按当前权益恢复。")
            Text("积分与有效期：2000 积分可兑换 7 天 Pro，不要求先购买普通会员。双倍积分正式开放后，所有合法有效 Pro 按同一规则计算合格赚取的额外积分。腾讯视频 VIP 月卡计划为 5000 积分，当前不可兑换。")
            Text("计费与查询：购买、升级、续费及到期时的有效权益由服务端按双余额正式合同核算。本页不发放积分。")
            Divider()
            PurchasePanel()
        }.font(.footnote)
    }
}

struct ActivityMembershipPanel: View {
    @EnvironmentObject private var model: AccountPresentation
    var body: some View {
        let visibility = ActivityAvailability.evaluate(now: Date(), serverOpen: nil)
        VStack(alignment: .leading, spacing: 6) {
            if visibility == .ended {
                Text("活动已结束")
            } else {
                Text("普通邀新与星耀创始者：活动状态待服务端核验，未开放入口。")
            }
            Text("积分规则：\(Membership.sevenDayProPoints) 积分兑换 7 天 Pro；服务端兑换接口未接入。")
            if let account = model.account {
                let paused = account.reconciledDevices(at: Date()).devices.filter { $0.access == .quotaPaused }.count
                if paused > 0 { Text("超额访问已暂停：\(paused) 台；保留设备记录。恢复 Pro 后仍需重新核验。") }
            }
        }.font(.footnote)
    }
}

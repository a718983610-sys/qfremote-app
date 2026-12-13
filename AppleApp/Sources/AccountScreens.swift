import SwiftUI
import SafariServices
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AccountPresentation: ObservableObject {
    @Published private(set) var account: VerifiedAccount?
    @Published private(set) var status = ""
    @Published private(set) var busy = false
    let coordinator: AccountCoordinator
    var configured: Bool { coordinator.canAuthenticate }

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
}

struct AccountPanel: View {
    @EnvironmentObject var model: AccountPresentation
    @State private var username = ""
    @State private var password = ""
    @State private var website = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.account != nil {
                Button("退出登录") { Task { await model.signOut() } }
                    .panelButtonStyle().disabled(model.busy)
            } else if model.configured {
                Text("账号登录").font(.headline).accessibilityAddTraits(.isHeader)
                TextField("账号", text: $username).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("密码", text: $password).textContentType(.password)
                Button("登录") {
                    let entered = password
                    password = ""
                    Task { await model.signIn(username, entered) }
                }
                .panelButtonStyle()
                .disabled(model.busy || username.isEmpty || password.isEmpty)
            } else {
                Text("这个版本还不能验证账号，因此不会要求你输入密码。").font(.footnote)
            }
            if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
            VStack(alignment: .leading, spacing: 6) {
                Text("在官网办理").font(.headline).accessibilityAddTraits(.isHeader)
                Text("注册、购买密钥和付款都在官网完成。网页可能需要另行登录，App 不会将密码或登录凭据传给网页。")
                    .font(.footnote).foregroundStyle(.secondary)
                OfficialAccountLinks(destinations: AccountWebDestination.allCases) {
                    password = ""
                }
            }
            .panelCard()
            Divider()
            Button {
                password = ""
                website = true
            } label: {
                Label("打开 QFRemote 官网", systemImage: "arrow.up.right")
                    .frame(minHeight: 44)
            }
            .disabled(model.busy)
            Text("可在官网查看协议正文或咨询客服。")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .sheet(isPresented: $website, onDismiss: {
            if model.account != nil { Task { await model.refresh() } }
        }) {
            if let url = URL(string: "https://qfremote.top") { OfficialSafari(url: url) }
        }
    }
}

private extension AccountWebDestination {
    var symbol: String {
        switch self {
        case .register: return "person.badge.plus"
        case .purchase: return "key"
        case .recovery: return "person.crop.circle.badge.questionmark"
        case .support: return "bubble.left.and.bubble.right"
        case .terms: return "doc.text"
        case .privacy: return "hand.raised"
        }
    }

    var webHint: String {
        switch self {
        case .support: return "打开官方网页客服，无需先登录 App"
        case .terms, .privacy: return "打开官方网页查看正文"
        default: return "打开 QFRemote 官方网页，可能需要另行登录"
        }
    }
}

/// Both entry points use the same fixed destinations. Returning from Safari never
/// signs in a new user or grants membership; only revalidate an existing account.
private struct OfficialAccountLinks: View {
    let destinations: [AccountWebDestination]
    let beforeOpening: () -> Void
    @EnvironmentObject private var model: AccountPresentation
    @State private var webDestination: AccountWebDestination?

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp1)) {
            ForEach(destinations) { destination in
                if destination == .support {
                    Divider()
                    Text("客服与协议").font(.headline).accessibilityAddTraits(.isHeader)
                    Text("未登录也可打开网页客服。请勿在聊天中发送密码、完整密钥或未打码的截图。")
                        .font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button {
                    beforeOpening()
                    webDestination = destination
                } label: {
                    HStack(spacing: CGFloat(QFDesignTokens.sp2)) {
                        Label(destination.title, systemImage: destination.symbol)
                            .labelStyle(.titleAndIcon)
                            .fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right").font(.footnote)
                            .foregroundStyle(.secondary).accessibilityHidden(true)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(model.busy)
                .accessibilityLabel(Text(destination.title))
                .accessibilityHint(Text(destination.webHint))
                .accessibilityIdentifier("account.website.\(destination.id)")
            }
        }
        .sheet(item: $webDestination, onDismiss: {
            if model.account != nil { Task { await model.refresh() } }
        }) { destination in
            OfficialAccountPage(destination: destination) { webDestination = nil }
        }
    }
}

/// The failure belongs to this presentation, not the next link. A successful
/// browser load is not evidence of a reply, an account change or a policy version.
private struct OfficialAccountPage: View {
    let destination: AccountWebDestination
    let close: () -> Void
    @State private var failed = false

    var body: some View {
        if let url = destination.url, !failed {
            OfficialSafari(url: url, onFailure: { failed = true }, onFinish: close)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) {
                    Label("未能打开网页：\(destination.title)", systemImage: "exclamationmark.circle")
                        .font(.headline).accessibilityAddTraits(.isHeader)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("请检查网络，关闭后重新打开此入口。")
                        .fixedSize(horizontal: false, vertical: true)
                    Button("关闭", action: close).panelButtonStyle()
                }
                .panelCard()
                .padding()
            }
            .accessibilityIdentifier("account.website.loadFailed")
        }
    }
}

private struct OfficialSafari: UIViewControllerRepresentable {
    let url: URL
    var onFailure: (() -> Void)? = nil
    var onFinish: (() -> Void)? = nil

    final class Coordinator: NSObject, SFSafariViewControllerDelegate {
        let page: OfficialSafari
        init(_ page: OfficialSafari) { self.page = page }
        func safariViewController(_ controller: SFSafariViewController, didCompleteInitialLoad success: Bool) {
            if !success { page.onFailure?() }
        }
        func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
            page.onFinish?()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let controller = SFSafariViewController(url: url)
        if onFailure != nil || onFinish != nil { controller.delegate = context.coordinator }
        return controller
    }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

/// Keep the service's machine representation intact; show human-readable terms on screen.
private enum DeviceLabels {
    static func capacity(_ limit: QuotaLimit) -> String {
        switch limit {
        case .limited(let count): return "\(count) 台"
        case .unlimited: return "不限台数"
        }
    }

    static func platform(_ platform: DevicePlatform) -> String {
        switch platform {
        case .windows: return "Windows"
        case .android: return "Android"
        case .iPhone: return "iPhone"
        case .iPad: return "iPad"
        }
    }

    static func status(_ state: DeviceAccessState) -> String {
        switch state {
        case .active: return "有效"
        case .quotaPaused: return "超出名额，访问已暂停"
        case .membershipPaused: return "会员权益不可用，访问已暂停"
        case .revalidationPaused: return "等待重新核验"
        case .blocked: return "暂不可用"
        }
    }
}

struct DeviceEntitlementPanel: View {
    @EnvironmentObject var model: AccountPresentation
    var body: some View {
        if let account = model.account {
            let now = Date()
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("设备绑定名额").font(.headline).accessibilityAddTraits(.isHeader)
                    Text("电脑：\(DeviceLabels.capacity(account.quota(pool: .computer, at: now)))")
                    Text("移动设备：\(DeviceLabels.capacity(account.quota(pool: .mobile, at: now)))")
                    Text("Android、iPhone 和 iPad 共用移动设备名额。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .panelCard()
                ForEach(account.reconciledDevices(at: now).devices, id: \.id) { device in
                    VStack(alignment: .leading, spacing: 4) {
                        Label(DeviceLabels.platform(device.platform), systemImage: device.access == .active ? "checkmark.circle" : "pause.circle")
                        Text(DeviceLabels.status(device.access)).font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } else {
            Text("没有已核实的设备清单。普通会员可绑定 2 台电脑和合计 2 台移动设备（Android、iPhone 和 iPad 共用）。Pro 会员设备绑定名额不限。")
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
/// 购买与付款统一在官网完成，原生页面只展示说明和官网入口。
struct MembershipComparisonPanel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("普通与 Pro 权益对比").font(.headline).accessibilityAddTraits(.isHeader)
            Text("普通会员：¥2／1天、¥6／7天、¥9.9／30天、¥18／永久。普通会员可绑定 2 台电脑和合计 2 台移动设备（含 Android、iPhone、iPad）。")
            Text("Pro 会员：1 天 ¥2、7 天 ¥6、30 天 ¥18（Pro 升级费用），不出售永久 Pro。Pro 的设备绑定名额不限，不代表无限并发或资源。过期超额设备暂停，不删除；续费后按当前权益恢复。")
            Text("积分与有效期：2000 积分可兑换 7 天 Pro，不要求先购买普通会员。双倍积分正式开放后，所有合法有效 Pro 按同一规则计算合格赚取的额外积分。腾讯视频 VIP 月卡计划为 5000 积分，当前不可兑换。")
            Text("计费与查询：购买、升级、续费及到期时的有效权益由服务端按双余额正式合同核算。本页不发放积分。")
            Divider()
            Text("购买密钥、支付或查看订单，请在官网登录购买时使用的账号。")
                .foregroundStyle(.secondary)
            OfficialAccountLinks(destinations: [.purchase], beforeOpening: {})
                .font(.body)
        }.font(.footnote)
    }
}

struct ActivityMembershipPanel: View {
    @EnvironmentObject private var model: AccountPresentation
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            PublicInvitePanel().font(.body)
            Text("积分规则：\(Membership.sevenDayProPoints) 积分兑换 7 天 Pro；服务端兑换接口未接入。")
            if let account = model.account {
                let paused = account.reconciledDevices(at: Date()).devices.filter { $0.access == .quotaPaused }.count
                if paused > 0 { Text("超额访问已暂停：\(paused) 台；保留设备记录。恢复 Pro 后仍需重新核验。") }
            }
        }.font(.footnote)
    }
}

private struct PublicInvitePanel: View {
    @EnvironmentObject private var model: AccountPresentation
    @Environment(\.scenePhase) private var scene
    @State private var activity = PublicInvitePresentation()
    @State private var explanation: Explanation?

    private struct Explanation: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var body: some View {
        let ticket = activity.generation
        VStack(alignment: .leading, spacing: 8) {
            Text("普通邀新与星耀创始者").font(.headline).accessibilityAddTraits(.isHeader)
            switch activity.phase {
            case .unknown:
                Text("活动状态尚未确认。")
            case .loading:
                HStack(spacing: 8) {
                    ProgressView().accessibilityHidden(true)
                    Text("正在核对活动状态…")
                }
            case .unavailable:
                Text("暂时无法确认活动状态，请稍后重试。")
            case .notLaunched:
                Text("活动尚未开放。")
            case .ended:
                Text("活动已结束")
            case .open:
                Text("活动已开放，截止至北京时间 2030 年 1 月 1 日（含当天）。")
                Text("官网仅提供活动说明，不显示个人邀请码或邀请进度。")
                    .font(.footnote).foregroundStyle(.secondary)
                Button { activity.requestExplanation() } label: {
                    Label("查看官网活动说明", systemImage: "arrow.up.right")
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44)
                }
                .accessibilityHint("重新确认活动开放后，打开官方网页。")
                .accessibilityIdentifier("invite.explanation")
            }
            if activity.phase != .loading && activity.phase != .ended {
                Button("刷新活动状态") { activity.reset() }
                    .panelButtonStyle()
                    .accessibilityIdentifier("invite.refresh")
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .panelCard()
        .task(id: ticket) { await check(ticket) }
        .onChange(of: model.account?.session) { _ in
            explanation = nil
            activity.reset()
        }
        .onChange(of: scene) { _ in activity.reset() }
        .onDisappear { activity.reset() }
        .sheet(item: $explanation, onDismiss: { activity.reset() }) { item in
            OfficialSafari(url: item.url)
        }
    }

    @MainActor private func check(_ ticket: UUID) async {
        guard !Task.isCancelled, scene == .active, explanation == nil,
              activity.begin(ticket, at: Date()) else { return }
        let priorSession = model.account?.session
        let result = await PublicInviteActivity.fetch()
        guard !Task.isCancelled, scene == .active, activity.generation == ticket,
              priorSession == model.account?.session else { return }
        if let url = activity.finish(result, ticket: ticket, at: Date()) {
            explanation = Explanation(url: url)
            return
        }
        // Never poll in the background. A displayed status expires without reusing it.
        guard activity.phase != .ended, let deadline = ActivityAvailability.endExclusive else { return }
        let interval = min(60, max(0, deadline.timeIntervalSinceNow))
        do { try await Task.sleep(for: .seconds(interval)) }
        catch { return }
        guard !Task.isCancelled else { return }
        activity.expire(ticket, at: Date())
    }
}

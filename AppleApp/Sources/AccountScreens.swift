import SwiftUI
import SafariServices
import UIKit
import AppleClientServices
import QFRemoteAppleCore

@MainActor final class AccountPresentation: ObservableObject {
    @Published private(set) var account: VerifiedAccount?
    @Published private(set) var feedback = AccountFormFeedback.idle
    var busy: Bool { feedback.busy }
    let coordinator: AccountCoordinator
    var configured: Bool { coordinator.canAuthenticate }

    init(coordinator: AccountCoordinator) { self.coordinator = coordinator }

    // Reserve the shared form before the first suspension. Never reread a view's
    // editable username after the button or keyboard captured the password.
    func signIn(_ username: String, _ password: String) {
        guard configured, account == nil, !busy,
              AccountFormFeedback.nextField(username: username, hasPassword: !password.isEmpty) == nil else { return }
        feedback = .pending(.signIn)
        Task {
            do {
                try await coordinator.signIn(username: username, password: password)
                account = coordinator.account
                feedback = .idle
            } catch {
                account = nil
                feedback = .failed(.signIn)
            }
        }
    }

    func refresh() async {
        guard configured, !busy else { return }
        feedback = .pending(.refresh)
        account = nil
        do {
            try await coordinator.revalidate()
            account = coordinator.account
            feedback = .idle
        } catch { feedback = .failed(.refresh) }
    }

    func signOut() async {
        guard !busy else { return }
        feedback = .pending(.signOut)
        account = nil
        do {
            try await coordinator.signOut()
            feedback = .signedOut
        } catch { feedback = .failed(.signOut) }
    }
}

struct AccountPanel: View {
    @EnvironmentObject var model: AccountPresentation
    @State private var username = ""
    @State private var password = ""
    @State private var website = false
    @FocusState private var focusedField: AccountFormFeedback.Field?
    @AccessibilityFocusState private var feedbackFocused: Bool

    private var missingField: AccountFormFeedback.Field? {
        AccountFormFeedback.nextField(username: username, hasPassword: !password.isEmpty)
    }

    private func clearEntry() {
        focusedField = nil
        password = ""
    }

    private func submit() {
        guard !model.busy else { return }
        if let missingField {
            focusedField = missingField
            return
        }
        model.signIn(username, password)
        clearEntry()
    }

    private var signInForm: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) {
            Text("账号登录").font(.headline).accessibilityAddTraits(.isHeader)
            TextField("账号", text: $username)
                .textContentType(.username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focusedField, equals: .username)
                .submitLabel(.next)
                .onSubmit {
                    focusedField = AccountFormFeedback.nextField(username: username,
                        hasPassword: !password.isEmpty, fromUsername: true)
                }
                .frame(minHeight: 44)
                .accessibilityIdentifier("account.username")
            SecureField("密码", text: $password)
                .textContentType(.password)
                .focused($focusedField, equals: .password)
                .submitLabel(.go)
                .onSubmit { submit() }
                .frame(minHeight: 44)
                .accessibilityIdentifier("account.password")
            Button("登录", action: submit)
                .panelButtonStyle()
                .disabled(missingField != nil)
                .accessibilityIdentifier("account.signIn")
        }
        .disabled(model.busy)
    }

    private var feedback: some View {
        Group {
            if let message = model.feedback.message {
                Label {
                    Text(message)
                        .foregroundStyle(Color.qf(.textPrimary))
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    if model.busy {
                        ProgressView().accessibilityHidden(true)
                    } else {
                        Image(systemName: model.feedback.isFailure ? "exclamationmark.circle" : "checkmark.circle")
                            .foregroundStyle(Color.qf(model.feedback.isFailure ? .danger : .success))
                            .accessibilityHidden(true)
                    }
                }
                .font(.callout)
                .multilineTextAlignment(.leading)
                .accessibilityElement(children: .combine)
                .accessibilityFocused($feedbackFocused)
                .accessibilityIdentifier("account.feedback")
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) {
            if model.account != nil {
                Button("退出登录") { Task { await model.signOut() } }
                    .panelButtonStyle().disabled(model.busy)
            } else if model.configured {
                if !model.feedback.hidesEntry { signInForm }
            } else {
                Text("这个版本还不能验证账号，因此不会要求你输入密码。").font(.footnote)
            }
            feedback
            VStack(alignment: .leading, spacing: 6) {
                Text("在官网办理").font(.headline).accessibilityAddTraits(.isHeader)
                Text("注册、购买密钥和付款都在官网完成。网页可能需要另行登录，App 不会将密码或登录凭据传给网页。")
                    .font(.footnote).foregroundStyle(.secondary)
                OfficialAccountLinks(destinations: AccountWebDestination.allCases, beforeOpening: clearEntry)
            }
            .panelCard()
            Divider()
            Button {
                clearEntry()
                website = true
            } label: {
                Label("打开 QFRemote 官网", systemImage: "arrow.up.right")
                    .frame(minHeight: 44)
            }
            .disabled(model.busy)
            Text("可在官网查看协议正文或咨询客服。")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .onChange(of: model.feedback) { next in
            if next.busy { clearEntry() }
            feedbackFocused = next.isFailure || next == .signedOut
        }
        .onDisappear(perform: clearEntry)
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

/// The status endpoint reports occupied slots, not a roster of controllable targets.
private struct DeviceUsageCard: View {
    let account: VerifiedAccount

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
            Text("上次核验的绑定用量").font(.headline).accessibilityAddTraits(.isHeader)
            if let usage = account.slotUsage {
                // A single local redraw at the first expiry; no polling or implicit action.
                TimelineView(.explicit([usage.recordedAt, usage.validUntil])) { _ in
                    if usage.isCurrent(at: Date()) {
                        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp1)) {
                            Label("电脑：\(Self.count(usage.computer))", systemImage: "desktopcomputer")
                                .accessibilityIdentifier("devices.used.computer")
                            Label("移动设备：\(Self.count(usage.mobile))", systemImage: "iphone")
                                .accessibilityIdentifier("devices.used.mobile")
                            Text("核验时间：\(usage.recordedAt.formatted(date: .abbreviated, time: .shortened))")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        Text("绑定用量已过期，请重新核验。")
                    }
                }
            } else {
                Text("已用台数尚未核实，不能据此判断剩余名额。")
            }
            if account.registry.devices.isEmpty {
                Text("尚未取得设备明细。已用台数不代表在线或可远控的设备数量。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(.leading)
        .panelCard()
    }

    private static func count(_ value: Int?) -> String {
        value.map { "已用 \($0) 台" } ?? "已用台数未核实"
    }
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

/// iPhone / iPad 共享。按余额与会话的实际边界更新；从后台回来不复用旧帧日期。
private struct VerifiedMembership<Content: View>: View {
    let account: VerifiedAccount
    @ViewBuilder let content: (MembershipTier, Date) -> Content

    var body: some View {
        TimelineView(.explicit(account.membershipReviewDates(from: Date()))) { _ in
            let now = Date()
            if let tier = account.displayedMembership(at: now) {
                content(tier, now)
            } else {
                Text("登录已过期，请重新登录后核对会员和设备名额。")
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct DeviceEntitlementPanel: View {
    @EnvironmentObject var model: AccountPresentation
    var body: some View {
        if let account = model.account {
<<<<<<< HEAD
            VerifiedMembership(account: account) { _, now in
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
=======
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
                DeviceUsageCard(account: account)
                ForEach(account.reconciledDevices(at: now).devices, id: \.id) { device in
                    VStack(alignment: .leading, spacing: 4) {
                        Label(DeviceLabels.platform(device.platform), systemImage: device.access == .active ? "checkmark.circle" : "pause.circle")
                        Text(DeviceLabels.status(device.access)).font(.footnote).foregroundStyle(.secondary)
>>>>>>> bac711e (Batch 17: report capped admin counts and verified device state honestly)
                    }
                }
            }
        } else {
            Text("没有已核实的设备清单。普通会员可绑定 2 台电脑和合计 2 台移动设备（Android、iPhone 和 iPad 共用）。Pro 会员设备绑定名额不限。")
        }
    }
}

/// Available offline, including before login. Only a verified deadline can
/// schedule a warning; the disclosure never requests or performs a renewal.
private struct SigningGuide: View {
    let lifecycle: SigningLifecycle?
    @Environment(\.scenePhase) private var scene

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
            if scene == .active, let lifecycle, lifecycle.expiresAt != nil || lifecycle.lastFailure != nil {
                TimelineView(.explicit(SigningGuidance.reviewDates(for: lifecycle, from: Date()))) { _ in
                    let guidance = SigningGuidance(lifecycle, at: Date())
                    VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                        if let reminder = guidance.reminder {
                            Label(reminder, systemImage: "clock")
                                .font(.subheadline).fontWeight(.semibold)
                                .accessibilityIdentifier("signing.reminder")
                        }
                        if let failure = guidance.failure {
                            Label(failure, systemImage: "exclamationmark.circle")
                                .font(.footnote)
                                .accessibilityIdentifier("signing.lastFailure")
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }

            DisclosureGroup {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                    Text("免费签名通常为 7 天，实际到期时间请在 AltStore Classic 中确认。续签不会延长会员有效期。")
                    Text("1. 在电脑上打开 AltServer，保持 iPhone 或 iPad 与电脑连接。")
                    Text("2. 在 AltStore Classic 中找到 QFRemote，按提示刷新，再核对新的到期时间。")
                    Text("请在自己的设备上完成验证，不要向他人提供 Apple 账户密码或验证码。")
                        .foregroundStyle(.secondary)
                }
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
            } label: {
                Label("AltStore 续签指引", systemImage: "calendar")
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("signing.guide")
        }
        .multilineTextAlignment(.leading)
        .panelCard()
    }
}

struct LifecyclePanel: View {
    @EnvironmentObject var model: AccountPresentation
    var body: some View {
        if let account = model.account {
            VerifiedMembership(account: account) { tier, _ in
                Text(tier == .pro ? "会员：Pro" : tier == .standard ? "会员：普通" : "会员：无有效权益")
            }
            let signing = account.signing.assessed(at: Date())
            if signing.expectedCanLaunch == false {
                Text("签名状态不可用，请查看 AltStore 续签指引；会员计时不变。")
            } else if let expiry = signing.expiresAt {
                Text("签名到期：\(expiry.formatted())")
            } else { Text("签名状态：未核验") }
        } else {
            Text("会员：未核验；签名：未核验。两套有效期独立。")
        }
        SigningGuide(lifecycle: model.account?.signing)
    }
}

/// Purchase stays on the official website. Prices are informative, not tappable SKUs.
struct MembershipComparisonPanel: View {
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp4)) {
            Text("普通与 Pro 权益对比").font(.headline).accessibilityAddTraits(.isHeader)
            plans("普通会员", rows: MembershipPriceRow.standard,
                  note: "普通会员可绑定 2 台电脑和合计 2 台移动设备（含 Android、iPhone、iPad）。")
            plans("Pro 升级费用", rows: MembershipPriceRow.proUpgrade,
                  note: "不出售永久 Pro。Pro 的设备绑定名额不限，不代表无限并发或资源。过期超额设备暂停，不删除；续费后按当前权益恢复。")

            VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                Text("积分与有效期").font(.headline).accessibilityAddTraits(.isHeader)
                Text("2000 积分可兑换 7 天 Pro，不要求先购买普通会员。每月限兑 1 次，每年限兑 12 次。")
                Text("积分兑换不计真实付费，不开通网页版远程控制。")
                Text("本 App 不办理积分兑换。请登录网页版，在「福利中心」查看可兑换项目和记录。")
                Text("双倍积分正式开放后，所有合法有效 Pro 按同一规则计算合格赚取的额外积分。")
                Text("腾讯视频 VIP 月卡计划为 5000 积分，当前不可兑换。")
            }
            .panelCard()

            VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                Text("计费与查询").font(.headline).accessibilityAddTraits(.isHeader)
                Text("购买、升级、续费及到期时的有效权益由服务端按双余额正式合同核算。本页不发放积分。")
                Text("购买密钥、支付或查看订单，请在官网登录购买时使用的账号。")
                OfficialAccountLinks(destinations: [.purchase], beforeOpening: {})
                    .font(.body)
            }
            .panelCard()
        }
        .font(.subheadline)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func plans(_ title: String, rows: [MembershipPriceRow], note: String) -> some View {
        VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(rows) { row in
                fee(row)
            }
            Divider()
            Text(note)
        }
        .panelCard()
    }

    private func fee(_ row: MembershipPriceRow) -> some View {
        let term = Text(row.term)
        let price = Text(row.price).fontWeight(.semibold).monospacedDigit()
        let stacked = VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp1)) {
            term
            price
        }
        return Group {
            if typeSize.isAccessibilitySize {
                stacked
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: CGFloat(QFDesignTokens.sp2)) {
                        term.fixedSize()
                        Spacer(minLength: 0)
                        price.fixedSize()
                    }
                    stacked
                }
            }
        }
        .font(.body)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(row.spokenLabel))
        .accessibilityIdentifier("membership.price.\(row.id)")
    }
}

struct ActivityMembershipPanel: View {
    @EnvironmentObject private var model: AccountPresentation
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            PublicInvitePanel().font(.body)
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

    var body: some View {
        let ticket = activity.generation
        let expiry = activity.expiry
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
                Label("暂时无法确认活动状态，请稍后重试。", systemImage: "exclamationmark.circle")
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("invite.unavailable")
            case .notLaunched:
                Text("活动尚未开放。")
            case .ended:
                Text("活动已结束")
            case .open:
                Text("活动已开放，截止至北京时间 2030 年 1 月 1 日（含当天）。")
                Text("官网仅提供活动说明，不显示个人邀请码或邀请进度。")
                    .font(.footnote).foregroundStyle(.secondary)
                Text("说明页最多显示 1 分钟，切到后台或活动结束时会关闭。")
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
        .task(id: expiry) { await expireWhenDue(expiry) }
        .onChange(of: model.account?.session) { _ in activity.reset() }
        .onChange(of: scene) { _ in activity.reset() }
        .onDisappear {
            // A full-screen sheet can hide its presenter. Keep its own expiry running.
            if activity.explanation == nil { activity.reset() }
        }
        .sheet(item: Binding(get: { activity.explanation }, set: { item in
            if item == nil { activity.dismissExplanation(ticket, at: Date()) }
        })) { item in
            OfficialSafari(url: item.url)
                .task(id: expiry) { await expireWhenDue(expiry) }
        }
    }

    @MainActor private func check(_ ticket: UUID) async {
        guard !Task.isCancelled, scene == .active, activity.explanation == nil,
              activity.begin(ticket, at: Date()) else { return }
        let priorSession = model.account?.session
        let result = await PublicInviteActivity.fetch()
        guard !Task.isCancelled, scene == .active, activity.generation == ticket,
              priorSession == model.account?.session else { return }
        activity.finish(result, ticket: ticket, at: Date())
    }

    // A one-shot local deadline, never a background request or an automatic recheck.
    @MainActor private func expireWhenDue(_ expiry: PublicInvitePresentation.Expiry?) async {
        guard let expiry else { return }
        while !Task.isCancelled, activity.expiry == expiry {
            let remaining = expiry.date.timeIntervalSinceNow
            guard remaining > 0 else {
                activity.expireIfDue(expiry, at: Date())
                return
            }
            do { try await Task.sleep(for: .seconds(remaining)) }
            catch { return }
        }
    }
}

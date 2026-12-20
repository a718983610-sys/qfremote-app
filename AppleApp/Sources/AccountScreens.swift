import SwiftUI
import SafariServices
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
    @State private var webDestination: AccountWebDestination?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 12) {
                if model.account != nil {
                    Label("已登录", systemImage: "checkmark.circle").font(.headline)
                    Button("退出登录") { Task { await model.signOut() } }
                        .buttonStyle(.bordered).controlSize(.large).disabled(model.busy)
                } else if model.configured {
                    Text("使用账号登录").font(.headline)
                    TextField("账号", text: $username)
                        .textContentType(.username).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().qfrInput()
                    SecureField("登录密码", text: $password).textContentType(.password).qfrInput()
                    Button {
                        let entered = password
                        password = ""
                        Task { await model.signIn(username, entered) }
                    } label: {
                        Text(model.busy ? "正在登录…" : "登录")
                            .font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 26)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .buttonBorderShape(.roundedRectangle(radius: 10))
                    .disabled(model.busy || username.isEmpty || password.isEmpty)
                } else {
                    Label("登录暂未开放", systemImage: "person.crop.circle").font(.headline)
                    Text("此预览版还无法核验账号。你仍可浏览功能说明或打开反馈窗口。").foregroundStyle(.secondary)
                }
                if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
            }.qfrSurface()
            VStack(alignment: .leading, spacing: 4) {
                Text("账号与帮助").font(.headline)
                ForEach(AccountWebDestination.allCases) { destination in
                    Button {
                        password = ""
                        webDestination = destination
                    } label: {
                        HStack {
                            Text(destination.title).font(.body.weight(.medium))
                            Spacer()
                            Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityHint("在官方网页打开")
                    if destination != AccountWebDestination.allCases.last { Divider() }
                }
            }.qfrSurface()
            Text("官网可能需要单独登录。App 不会把你的密码发给网页。")
                .font(.footnote).foregroundStyle(.secondary)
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
            Label("暂无已核验的设备", systemImage: "laptopcomputer.and.iphone").font(.headline)
            Text("登录后可查看自己账号下的设备。普通会员可绑定 2 台电脑和 2 台移动设备，Pro 不限绑定名额。").foregroundStyle(.secondary)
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

/// 普通与 Pro 权益对比（四端口径，与网页/Windows/Android 定稿文案一致；只读说明，不受理购买）。
struct MembershipComparisonPanel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("普通与 Pro 权益对比").font(.headline)
            Text("普通会员：¥2／1天、¥6／7天、¥9.9／30天、¥18／永久。普通会员可绑定 2 台电脑和合计 2 台移动设备（含 Android、iPhone、iPad）。")
            Text("Pro 会员：Pro 三档金额为 ¥2、¥6、¥18，不出售永久 Pro。Pro 的设备绑定名额不限，不代表无限并发或资源。过期超额设备暂停，不删除；续费后按当前权益恢复。")
            Text("积分与有效期：2000 积分可兑换 7 天 Pro，不要求先购买普通会员。双倍积分正式开放后，所有合法有效 Pro 按同一规则计算合格赚取的额外积分。腾讯视频 VIP 月卡计划为 5000 积分，当前不可兑换。")
            Text("计费与查询：实际权益请以账号页面显示的服务端结果为准。本页只说明权益，不发放积分，不受理购买。")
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

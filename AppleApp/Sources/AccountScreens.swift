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
    @State private var website = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.account != nil {
                Button("退出登录") { Task { await model.signOut() } }.disabled(model.busy)
            } else if model.configured {
                TextField("账号", text: $username).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("密码", text: $password).textContentType(.password)
                Button("登录") {
                    let entered = password
                    password = ""
                    Task { await model.signIn(username, entered) }
                }.disabled(model.busy || username.isEmpty || password.isEmpty)
            } else {
                Text("NOT_IMPLEMENTED · 尚未配置原生登录接口，此构建不收集密码。").font(.footnote)
            }
            Button("打开 QFRemote 官网") { website = true }
            Text("注册、找回、购买和支付在官网进行。App 不接收网页凭据。").font(.footnote)
            if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
        }
        .sheet(isPresented: $website, onDismiss: { Task { await model.refresh() } }) {
            if let url = URL(string: "https://qfremote.top") { OfficialSafari(url: url) }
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

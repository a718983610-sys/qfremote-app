import Foundation
import UIKit
import UniformTypeIdentifiers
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
    @State private var showManualAccountHelp = false
    @State private var copiedAccountHelp: URL?
    @AccessibilityFocusState private var accountHelpHeadingFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.busy {
                ProgressView("正在核对账号状态")
                    .fixedSize(horizontal: false, vertical: true)
            } else if model.account != nil {
                Button {
                    Task { await model.refresh() }
                } label: {
                    Text("重新核对账号与设备")
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                .disabled(model.busy)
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
                Text("这个版本还不能验证账号，因此不会要求你输入密码。").font(.footnote)
            }
            if model.account == nil && model.configured && !model.busy {
                Text("打开网页前会清空此处输入的密码，不会把密码发送给网页。只查看帮助地址不影响输入。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("账号帮助与官方入口")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            ForEach(AccountWebDestination.allCases) { destination in
                Button {
                    password = ""
                    webDestination = destination
                } label: {
                    Text(destination.title)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                .accessibilityHint(destination == .closure ? "只打开说明，不会提交或撤回注销。" :
                                   (destination == .recovery ? "只打开说明，不会重置密码。" :
                                    (destination == .feedback ? "只打开说明，不会提交反馈。" : "")))
            }
            Text("注销说明不是受理回执。此候选版不能申请或撤回注销，15 天冷静期只是计划。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("入口会打开 QFRemote 官方网页。官网反馈表单暂未开放，可先查看求助说明。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。购买前，网页可能要求另行登录；App 不会把密码发给网页。")
                .font(.footnote)
            Text("先在本机只记版本、时间和复现步骤。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。")
                .font(.footnote)
            FeedbackLocalVersionNote()
            manualAccountHelp
            if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
        }
        .sheet(item: $webDestination) { destination in
            if let url = destination.url {
                OfficialSafari(url: url)
            } else {
                Text("暂时无法打开官方网页。")
            }
        }
    }

    private var manualAccountHelp: some View {
        DisclosureGroup(isExpanded: $showManualAccountHelp) {
            VStack(alignment: .leading, spacing: 12) {
                Text("可选取下方地址，网络恢复后在浏览器手动打开。这里不会提交申请或反馈。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach([AccountWebDestination.recovery, .closure, .feedback]) { destination in
                    if let url = destination.url {
                        manualAccountHelpRow(title: destination.title, url: url)
                    }
                }
                if let serviceHelp = AccountWebDestination.loginServiceHelpURL {
                    manualAccountHelpRow(title: "登录服务不可用", url: serviceHelp)
                }
                if let checklist = AccountWebDestination.feedbackChecklistURL {
                    manualAccountHelpRow(title: "反馈前脱敏清单", url: checklist)
                }
                Button {
                    showManualAccountHelp = false
                    if UIAccessibility.isVoiceOverRunning {
                        accountHelpHeadingFocused = true
                    }
                } label: {
                    Text("收起账号帮助地址")
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 6)
        } label: {
            Text("手动查看账号帮助地址")
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityFocused($accountHelpHeadingFocused)
        }
        .onChange(of: showManualAccountHelp) { expanded in
            if !expanded { copiedAccountHelp = nil }
        }
        .onDisappear { copiedAccountHelp = nil }
    }

    private func manualAccountHelpRow(title: String, url: URL) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: url.absoluteString)
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            Button {
                UIPasteboard.general.setItems(
                    [[UTType.plainText.identifier: url.absoluteString]],
                    options: [.localOnly: true]
                )
                copiedAccountHelp = url
                if UIAccessibility.isVoiceOverRunning {
                    UIAccessibility.post(notification: .announcement,
                                         argument: "已请求复制此说明地址。")
                }
            } label: {
                Text("复制地址")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.bordered)
            .accessibilityLabel(Text("复制地址：\(title)"))
            if copiedAccountHelp == url {
                Text("已请求复制此说明地址。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

private struct OfficialSafari: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

struct FeedbackLocalVersionNote: View {
    var body: some View {
        Text("需要记录版本时，去“设置 → 本机应用版本 → 查看本机安装版本”。只复制版本和构建号；查不到就记“未读取”，不要用官网发布版本替代。")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct LocalClientVersionPanel: View {
    @State private var requestedVersionCopy = false
    @State private var showVersionDetails = false
    @State private var showReleaseAddresses = false
    private enum HelpHeading: Hashable { case version, release }
    @AccessibilityFocusState private var versionHelpHeadingFocus: HelpHeading?
    private let releaseURL = URL(string: "https://qfremote.top/download/#apple")
    private let removalURL = URL(string: "https://qfremote.top/download/#before-uninstall-apple")
    private let updateURL = URL(string: "https://qfremote.top/download/#upgrade-apple")

    var body: some View {
        let installedVersion = bundleValue("CFBundleShortVersionString")
        let buildNumber = bundleValue("CFBundleVersion")
        VStack(alignment: .leading, spacing: 8) {
            Text("本机应用版本")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            DisclosureGroup(isExpanded: $showVersionDetails) {
                VStack(alignment: .leading, spacing: 8) {
                    versionRow("安装版本", value: installedVersion)
                    versionRow("构建号", value: buildNumber)
                    Text(installedVersion == "未读取" && buildNumber == "未读取"
                         ? "没有读到可复制的版本信息。下方仍可查看排查说明。"
                         : "以上信息来自本机 App，不判断本机是否需要更新。只可长按手动复制已读取的字段。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if installedVersion == "未读取" || buildNumber == "未读取" {
                        Text("如果本机版本未读取，请勿用官网发布版本替代。")
                            .font(.footnote).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if installedVersion == "未读取", buildNumber == "未读取", let updateGuide = updateURL {
                        Text("两项都未读取，请按原样记录。若正在排查更新或续签，可长按选取下方地址，在浏览器中手动打开。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text("Apple 更新与续签排查地址")
                            .font(.footnote)
                        Text(updateGuide.absoluteString)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button {
                        copyVersion(installedVersion: installedVersion, buildNumber: buildNumber)
                    } label: {
                        Text("复制本机版本信息")
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.bordered)
                    .disabled(installedVersion == "未读取" && buildNumber == "未读取")
                    .accessibilityHint("只复制版本和构建号，不含账号或设备编号。")
                    if requestedVersionCopy {
                        Text("已请求复制本机版本信息。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button {
                        closeLocalVersionHelp(.version)
                    } label: {
                        Text("收起此处本机版本")
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.bordered)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 6)
            } label: {
                Text(showVersionDetails ? "收起本机版本" : "查看本机安装版本")
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44, alignment: .leading)
                    .accessibilityFocused($versionHelpHeadingFocus, equals: .version)
            }
            .onChange(of: showVersionDetails) { expanded in
                if !expanded { requestedVersionCopy = false }
            }
            if let releasePage = releaseURL {
                Link(destination: releasePage) {
                    Text("查看 Apple 端官网发布说明")
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
            }
            if let updateGuide = updateURL {
                Text("更新或续签排查前，先点上方“查看本机安装版本”，记下版本和构建号。查不到就记“未读取”，不要用官网发布记录代替。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Link(destination: updateGuide) {
                    Text("查看 Apple 更新与续签排查")
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                .accessibilityHint("只查看官网说明，不会安装、续签或更新。")
            }
            if let removalGuide = removalURL {
                Link(destination: removalGuide) {
                    Text("查看 Apple 卸载或续签前指引")
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                .accessibilityHint("只查看官网说明，不会卸载或清除本机数据。")
            }
            if let releasePage = releaseURL, let removalGuide = removalURL {
                DisclosureGroup(isExpanded: $showReleaseAddresses) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("如果链接打不开，可长按复制下方地址，在浏览器中手动打开。")
                            .font(.footnote)
                            .fixedSize(horizontal: false, vertical: true)
                        Text("Apple 端官网发布说明")
                        Text(releasePage.absoluteString)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                        if let updateGuide = updateURL {
                            Text("Apple 更新与续签排查")
                            Text(updateGuide.absoluteString)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Text("Apple 卸载或续签前指引")
                        Text(removalGuide.absoluteString)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                        Button {
                            closeLocalVersionHelp(.release)
                        } label: {
                            Text("收起此处 Apple 指引地址")
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    Text("手动查看 Apple 版本、更新与卸载指引地址")
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44, alignment: .leading)
                        .accessibilityFocused($versionHelpHeadingFocus, equals: .release)
                }
            }
        }
        .onDisappear {
            showVersionDetails = false
            showReleaseAddresses = false
            requestedVersionCopy = false
            versionHelpHeadingFocus = nil
        }
    }

    private func closeLocalVersionHelp(_ target: HelpHeading) {
        switch target {
        case .version: showVersionDetails = false
        case .release: showReleaseAddresses = false
        }
        if UIAccessibility.isVoiceOverRunning {
            versionHelpHeadingFocus = target
        }
    }

    @ViewBuilder private func versionRow(_ title: String, value: String) -> some View {
        let row = Text(verbatim: "\(title)：\(value)")
            .monospacedDigit()
            .fixedSize(horizontal: false, vertical: true)
        if value == "未读取" {
            row
        } else {
            row.textSelection(.enabled)
        }
    }

    private func copyVersion(installedVersion: String, buildNumber: String) {
        guard installedVersion != "未读取" || buildNumber != "未读取" else { return }
        let text = "QFRemote 安装版本：\(installedVersion)\n构建号：\(buildNumber)"
        UIPasteboard.general.setItems(
            [[UTType.plainText.identifier: text]],
            options: [.localOnly: true]
        )
        requestedVersionCopy = true
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: "已请求复制本机版本信息。")
        }
    }

    private func bundleValue(_ key: String) -> String {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
              value.range(of: #"\A[0-9]+(?:\.[0-9]+){0,2}\z"#, options: .regularExpression) != nil else {
            return "未读取"
        }
        return value
    }
}

struct DeviceEntitlementPanel: View {
    @EnvironmentObject var model: AccountPresentation
    var openAccount: (() -> Void)? = nil

    var body: some View {
        let now = Date()
        VStack(alignment: .leading, spacing: 10) {
            if model.busy {
                deviceListStatus("正在核对设备清单")
            } else if let account = model.account,
                      case .authenticated = account.session.evaluated(at: now) {
                let devices = account.reconciledDevices(at: now).devices
                if devices.isEmpty {
                    deviceListStatus("已核对，暂无设备记录")
                } else {
                    deviceListStatus("已核对的设备记录")
                }
                Text("设备记录：\(devices.count) 台。记录数量不是套餐名额。")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Text("电脑名额：\(account.quota(pool: .computer, at: now).machineDescription)")
                Text("移动共享名额：\(account.quota(pool: .mobile, at: now).machineDescription)")
                ForEach(devices, id: \.id) { device in
                    Label(device.platform.rawValue, systemImage: device.access == .active ? "circle" : "pause.circle")
                        .accessibilityValue(device.access == .active ? "有效" : "访问暂停或不可用")
                }
                Text("设备名单不代表可建立远程连接。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                deviceListStatus("尚未核对设备清单")
                Text(model.configured
                     ? "请在「登录」页核对账号后再回来。"
                     : "当前版本无法核对账号，因此不会显示设备清单或名额。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let openAccount {
                    Button(action: openAccount) {
                        Text(model.configured ? "前往登录页核对账号" : "前往账号帮助")
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint("仅切换到 App 内的账号页面，不会提交资料或连接设备。")
                }
            }
        }
    }

    private func deviceListStatus(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.headline)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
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
            Text("会员：未核验；签名：未核验。两套有效期独立。未核对不代表已过期。")
        }
        if let guide = URL(string: "https://qfremote.top/help/#expiry-next-steps") {
            Link(destination: guide) {
                Text("查看权益与到期说明")
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityHint("只打开官方说明，不会购买或续费。")
            EntitlementHelpAddress(guide: guide,
                                   disclosureTitle: "手动查看权益说明地址",
                                   copyTitle: "复制权益说明地址")
        }
        if let order = URL(string: "https://qfremote.top/help/#entitlement-unconfirmed") {
            Text("已付款时先核对原订单，不要重复付款。设备目录或签名状态都不是会员到期的凭证。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            EntitlementHelpAddress(guide: order,
                                   disclosureTitle: "已付款或权益未核对",
                                   copyTitle: "复制原订单核对说明地址")
        }
    }
}

private struct EntitlementHelpAddress: View {
    let guide: URL
    let disclosureTitle: String
    let copyTitle: String
    @State private var showExpiryAddress = false
    @State private var requestedExpiryCopy = false
    @AccessibilityFocusState private var expiryHelpHeadingFocused: Bool

    var body: some View {
        DisclosureGroup(isExpanded: $showExpiryAddress) {
            VStack(alignment: .leading, spacing: 8) {
                Text("可长按选取地址。只提供公开说明，不会核验权益、购买或续费。")
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: guide.absoluteString)
                    .font(.footnote)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                Button {
                    UIPasteboard.general.setItems(
                        [[UTType.plainText.identifier: guide.absoluteString]],
                        options: [.localOnly: true]
                    )
                    requestedExpiryCopy = true
                    if UIAccessibility.isVoiceOverRunning {
                        UIAccessibility.post(notification: .announcement,
                                             argument: "已请求复制此说明地址。")
                    }
                } label: {
                    Text(copyTitle)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                if requestedExpiryCopy {
                    Text("已请求复制此说明地址。")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button {
                    showExpiryAddress = false
                    if UIAccessibility.isVoiceOverRunning {
                        expiryHelpHeadingFocused = true
                    }
                } label: {
                    Text("收起说明地址")
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.bordered)
                .accessibilityLabel(Text("收起说明地址：\(disclosureTitle)"))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            Text(disclosureTitle)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityFocused($expiryHelpHeadingFocused)
        }
        .onChange(of: showExpiryAddress) { expanded in
            if !expanded { requestedExpiryCopy = false }
        }
        .onDisappear { requestedExpiryCopy = false }
    }
}

/// 普通与 Pro 权益对比（四端口径，与网页/Windows/Android 定稿文案一致；只读说明，不受理购买）。
struct MembershipComparisonPanel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("普通与 Pro 权益对比").font(.headline)
            Text("普通会员：¥2／1天、¥6／7天、¥9.9／30天、¥18／永久。普通会员可绑定 2 台电脑和合计 2 台移动设备（含 Android、iPhone、iPad）。")
            Text("Pro 会员：Pro 三档金额为 ¥2、¥6、¥18，不出售永久 Pro。Pro 的设备绑定名额不限，不代表无限并发或资源。Pro 到期后，普通会员仍在有效期内才可继续使用普通权益。超额设备暂停访问，不删除设备记录。权益恢复后也要重新核对设备。")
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

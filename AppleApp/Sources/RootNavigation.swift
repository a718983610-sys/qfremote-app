import SwiftUI

enum AppSection: String, CaseIterable, Hashable, Identifiable {
    case signIn, devices, remote, files, membership, settings, workspace, assistant

    var id: Self { self }

    var title: String {
        switch self {
        case .signIn: return "登录"
        case .devices: return "设备"
        case .remote: return "远控"
        case .files: return "文件"
        case .membership: return "会员"
        case .settings: return "设置"
        case .workspace: return "工作台"
        case .assistant: return "内置 AI"
        }
    }

    var symbol: String {
        switch self {
        case .signIn: return "person.crop.circle"
        case .devices: return "laptopcomputer.and.iphone"
        case .remote: return "display"
        case .files: return "folder"
        case .membership: return "star"
        case .settings: return "gearshape"
        case .workspace: return "rectangle.split.2x1"
        case .assistant: return "sparkles"
        }
    }

    var unavailable: String {
        switch self {
        case .signIn: return "未接入账号服务。这里不能登录、注册或购买。"
        case .devices: return "未接入设备清单、绑定或共享名额核验。"
        case .remote: return "登录后选择在线设备即可远控，桌面画面经同源安全会话加载。"
        case .files: return "文件传输、剪贴板和系统分享尚未接入。"
        case .membership: return "尚未读取会员或积分状态。下列仅为任务书规定的产品口径，不是报价接口。"
        case .settings: return "账户、主题偏好和签名状态管理尚未接入。"
        case .workspace: return "iPad 工作台骨架。"
        case .assistant: return "真实 AI 未接入。"
        }
    }
}

struct PhoneNavigation: View {
    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(AppSection.allCases.filter { $0 != .workspace }) { section in
                        NavigationLink(value: section) {
                            SectionLabel(section: section)
                        }
                    }
                } header: {
                    Text("工程预览 · P0")
                }
            }
            .navigationTitle("QFRemote")
            .navigationDestination(for: AppSection.self) { SectionScreen(section: $0) }
        }
    }
}

struct PadWorkspace: View {
    @State private var selection: AppSection? = .signIn

    var body: some View {
        NavigationSplitView {
            List(selection: $selection) {
                Section {
                    ForEach(AppSection.allCases) { section in
                        NavigationLink(value: section) {
                            SectionLabel(section: section)
                        }
                    }
                } header: {
                    Text("工作台 · P0")
                }
            }
            .navigationTitle("QFRemote")
        } detail: {
            if selection == .workspace {
                PadProfessionalWorkspace()
            } else if let selection {
                SectionScreen(section: selection)
            } else {
                Text("在侧栏选择入口").foregroundStyle(.secondary)
            }
        }
    }
}

struct SectionScreen: View {
    let section: AppSection
    @EnvironmentObject private var account: AccountPresentation
    @State private var dependencies: LiveRemoteAssembly?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if section == .signIn {
                    Image("BrandCore")
                        .renderingMode(.original)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 40, height: 40)
                        .accessibilityLabel("QFRemote 品牌核心标")
                }
                if section != .remote {
                    Text("NOT_IMPLEMENTED")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                    Text(section.unavailable).font(.body)
                }
                if section == .signIn { AccountPanel() }
                if section == .devices { DeviceEntitlementPanel() }
                if section == .files { SystemIntegrationPanel() }
                if section == .assistant { AssistantDemoPanel() }
                if section == .membership || section == .settings { LifecyclePanel() }
                if section == .settings { AppearancePanel(isPro: account.account?.effectiveTier(at: Date()) == .pro) }
                if section == .membership { ActivityMembershipPanel() }
                if section == .membership { MembershipComparisonPanel() }
                if section == .remote { RemotePanel(assembly: dependencies) }
                if section == .membership {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("普通：1 天 ¥2／7 天 ¥6／30 天 ¥9.9／永久 ¥18")
                        Text("Pro：1 天 ¥2／7 天 ¥6／30 天 ¥18；无永久 Pro")
                        Text("2000 积分兑换 7 天 Pro；P0 不开放兑换。")
                    }
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: 580, alignment: .leading)
            .padding()
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .navigationTitle(section.title)
        .onAppear {
            if section == .remote && dependencies == nil {
                dependencies = LiveRemoteAssembly()
            }
        }
    }
}

private struct SectionLabel: View {
    let section: AppSection
    @EnvironmentObject private var account: AccountPresentation
    @EnvironmentObject private var appearance: AppearancePresentation

    var body: some View {
        let active = appearance.wantsObsidian && account.account?.effectiveTier(at: Date()) == .pro
        let variants: [AppSection: String] = [.settings: "gearshape.fill", .files: "folder.fill", .membership: "star.fill", .signIn: "person.crop.circle.fill"]
        Label(section.title, systemImage: active ? variants[section, default: section.symbol] : section.symbol)
    }
}

import SwiftUI
import AppleClientServices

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

}

// Keep system text scaling and contrast, including accessibility sizes.
extension View {
    func qfrSurface() -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        return self
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: shape)
            .overlay(shape.strokeBorder(Color(uiColor: .separator), lineWidth: 1))
            .shadow(color: .black.opacity(0.035), radius: 6, y: 2)
    }
    func qfrInput() -> some View {
        self.padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10))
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
                    Text("3.0 预览 · 部分功能暂未开放")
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
                    Text("3.0 预览")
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
                    HStack(spacing: 12) {
                        Image("BrandCore")
                            .renderingMode(.original)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 44, height: 44)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("QFRemote").font(.system(.title, design: .rounded).weight(.semibold))
                            Text("3.0 预览").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                        }
                    }
                }
                if section == .signIn { AccountPanel() }
                if section == .devices { VStack(alignment: .leading, spacing: 12) { DeviceEntitlementPanel() }.qfrSurface() }
                if section == .files { SystemIntegrationPanel() }
                if section == .assistant { AssistantDemoPanel() }
                if section == .membership || section == .settings { VStack(alignment: .leading, spacing: 12) { LifecyclePanel() }.qfrSurface() }
                if section == .settings { AppearancePanel(isPro: account.account?.effectiveTier(at: Date()) == .pro) }
                if section == .membership { VStack(alignment: .leading, spacing: 12) { ActivityMembershipPanel() }.qfrSurface() }
                if section == .membership { VStack(alignment: .leading, spacing: 12) { MembershipComparisonPanel() }.qfrSurface() }
                if section == .remote { RemotePanel(assembly: dependencies) }
                if section == .workspace {
                    Text("工作台是 iPad 专属预览。").foregroundStyle(.secondary)
                }
            }
            .font(.subheadline)
            .lineSpacing(3)
            .frame(maxWidth: section == .remote ? .infinity : 640, alignment: .leading)
            .padding()
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .navigationTitle(section.title)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if section == .remote && ProductSessionContract.bundled.permitsLegacyRemoteFlow && dependencies == nil {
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
            .font(.body.weight(.medium))
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
    }
}

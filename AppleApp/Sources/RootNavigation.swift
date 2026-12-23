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

struct PhoneNavigation: View {
    @State private var path: [AppSection] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    ForEach(AppSection.allCases.filter { $0 != .workspace }) { section in
                        NavigationLink(value: section) {
                            SectionLabel(section: section)
                        }
                    }
                } header: {
                    Text("工程预览，部分功能尚不可用")
                }
            }
            .navigationTitle("QFRemote")
            .navigationDestination(for: AppSection.self) { section in
                SectionScreen(section: section, openAccount: { path.append(.signIn) })
            }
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
                SectionScreen(section: selection, openAccount: { self.selection = .signIn })
                    .id(selection)
            } else {
                Text("在侧栏选择入口").foregroundStyle(.secondary)
            }
        }
    }
}

enum NativeDirectoryTopAnchor: Hashable { case header }

private struct ScrollToDirectoryTopKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
    var scrollToDirectoryTop: () -> Void {
        get { self[ScrollToDirectoryTopKey.self] }
        set { self[ScrollToDirectoryTopKey.self] = newValue }
    }
}

struct SectionScreen: View {
    let section: AppSection
    var openAccount: (() -> Void)? = nil
    @EnvironmentObject private var account: AccountPresentation
    @State private var dependencies: LiveRemoteAssembly?

    var body: some View {
        ScrollViewReader { proxy in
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
                    if section == .signIn { AccountPanel() }
                    if section == .devices { DeviceEntitlementPanel(openAccount: openAccount) }
                    if section == .files { SystemIntegrationPanel() }
                    if section == .assistant { AssistantDemoPanel() }
                    if section == .membership || section == .settings { LifecyclePanel() }
                    if section == .settings { AppearancePanel(isPro: account.account?.effectiveTier(at: Date()) == .pro) }
                    if section == .settings { LocalClientVersionPanel() }
                    if section == .membership { ActivityMembershipPanel() }
                    if section == .membership { MembershipComparisonPanel() }
                    if section == .remote { RemotePanel(assembly: dependencies, openAccount: openAccount) }
                    if section == .workspace {
                        Text("工作台是 iPad 专属预览。").foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: 580, alignment: .leading)
                .padding()
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .environment(\.scrollToDirectoryTop, {
                proxy.scrollTo(NativeDirectoryTopAnchor.header, anchor: .top)
            })
        }
        .navigationTitle(section.title)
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
    }
}

/// Shared layout for action groups that must still fit at accessibility text sizes.
struct PanelActions<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                vertical
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { content() }.fixedSize(horizontal: true, vertical: false)
                    vertical
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var vertical: some View {
        VStack(alignment: .leading, spacing: 12) { content() }
    }
}

private struct SelectedPanelCard: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let selected: Bool

    private var hairlineColor: Color {
        let rgb = QFDesignTokens.rgb(.calmLine, dark: colorScheme == .dark)
        return Color(
            red: Double((rgb >> 16) & 255) / 255,
            green: Double((rgb >> 8) & 255) / 255,
            blue: Double(rgb & 255) / 255
        )
    }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CGFloat(QFDesignTokens.calmCardRadius))
        let fade = Animation.easeInOut(duration: Double(QFDesignTokens.d2Ms) / 1000)
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .background(Color.secondary.opacity(0.08), in: shape)
            .overlay {
                if selected {
                    shape.strokeBorder(.tint, lineWidth: 2).allowsHitTesting(false)
                } else {
                    shape.strokeBorder(hairlineColor, lineWidth: 1).allowsHitTesting(false)
                }
            }
            .animation(reduceMotion ? nil : fade, value: selected)
    }
}

extension View {
    func panelCard(selected: Bool) -> some View {
        modifier(SelectedPanelCard(selected: selected))
    }
}

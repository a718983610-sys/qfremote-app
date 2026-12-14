import SwiftUI
import AppleClientServices

private extension AppSection {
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

/// Keep all navigation actions native: VoiceOver, keyboard and touch use
/// the same links and selection binding, not a separate tap recognizer.
private struct DirectoryRows: View {
    let layout: AppSection.Layout

    var body: some View {
        ForEach(AppSection.Category.allCases) { category in
            Section {
                ForEach(category.sections(for: layout)) { section in
                    NavigationLink(value: section) {
                        SectionLabel(section: section)
                            .lineLimit(nil)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint(Text(section.hint))
                    .accessibilityIdentifier("directory.\(section.rawValue)")
                }
            } header: {
                Text(category.heading)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            } footer: {
                if category == .account {
                    Text(layout == .pad ? "工作台预览，部分功能尚不可用" : "工程预览，部分功能尚不可用")
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

struct PhoneNavigation: View {
    var body: some View {
        NavigationStack {
            List { DirectoryRows(layout: .phone) }
                .navigationTitle("QFRemote")
                .navigationDestination(for: AppSection.self) { SectionScreen(section: $0) }
        }
    }
}

struct PadWorkspace: View {
    @State private var selection: AppSection? = .signIn
    @State private var columns: NavigationSplitViewVisibility = .automatic

    private func select(_ next: AppSection?) {
        selection = next
        // A compact Back/deselection must leave the directory reachable.
        columns = next == nil ? .all : .detailOnly
    }

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            List(selection: Binding(get: { selection }, set: select)) {
                DirectoryRows(layout: .pad)
            }
            .navigationTitle("QFRemote")
        } detail: {
            if selection == .workspace {
                PadProfessionalWorkspace(openRemote: { select(.remote) })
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
    @Environment(\.colorScheme) private var colorScheme
    @EnvironmentObject private var account: AccountPresentation
    @State private var dependencies: LiveRemoteAssembly?

    var body: some View {
        Group {
            if section == .remote {
                // The device list owns its scroll. Its session opens in an independent cover.
                RemotePanel(assembly: dependencies)
                    .onAppear {
                        if dependencies == nil { dependencies = LiveRemoteAssembly() }
                    }
            } else {
                sectionContent
            }
        }
        .navigationTitle(section.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var sectionContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if section == .signIn {
                    brandHeading
                    if let verified = account.account, !account.busy {
                        SignInStatusCard(verified: verified)
                    }
                    AccountPanel()
                }
                if section == .devices { DeviceEntitlementPanel() }
                if section == .files {
                    // Never retain another account’s transfer list, target or pending confirmation.
                    SystemIntegrationPanel().id(account.account?.session.accountID)
                }
                if section == .assistant { AssistantDemoPanel() }
                if section == .membership || section == .settings { LifecyclePanel() }
                if section == .settings { AppearancePanel(isPro: account.account?.effectiveTier(at: Date()) == .pro) }
                if section == .membership, let verified = account.account, !account.busy {
                    MembershipTermsCard(account: verified)
                }
                if section == .membership { ActivityMembershipPanel() }
                if section == .membership { MembershipComparisonPanel() }
                if section == .workspace {
                    Text("工作台是 iPad 专属预览。").foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: 580, alignment: .leading)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        // A long page must not leave the next iPad detail scrolled past its heading.
        .id(section)
        .textFieldStyle(.roundedBorder)
        .scrollDismissesKeyboard(.interactively)
    }

    // The original B mark is black on transparent. Keep the image unmodified and
    // give the entire heading a neutral surface so it remains legible in dark mode.
    private var brandHeading: some View {
        HStack(spacing: 8) {
            Image("BrandCore")
                .renderingMode(.original)
                .resizable()
                .scaledToFit()
                .frame(width: 40, height: 40)
                .accessibilityHidden(true)
            Text("QFRemote").font(.headline)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Color.black)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Color(white: colorScheme == .dark ? 0.64 : 0.92),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityAddTraits(.isHeader)
    }
}

/// Keep the original sign-out control. A cached account alone is not evidence
/// of a current login, and this note is not an automatic retry or a sign-out.
private struct SignInStatusCard: View {
    let verified: VerifiedAccount
    @Environment(\.scenePhase) private var scene

    var body: some View {
        let now = Date()
        let notice = SignInNotice(session: verified.session, at: now)
        TimelineView(.explicit(scene == .active ? notice.redrawDates : [now])) { _ in
            // Recompute on resume even if the scheduled redraw was missed.
            let phase = SignInNotice(session: verified.session, at: Date()).phase
            VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                Label(phase.title, systemImage: phase.symbol).font(.headline)
                Text(phase.guidance).font(.footnote).foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .panelCard()
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("account.localSession")
        }
    }
}

/// Give title and actions their full intrinsic width or put them on separate lines.
/// A regular size class alone does not guarantee a wide iPad detail pane.
struct PanelHeading<Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let trailing: Trailing

    init(_ title: String, @ViewBuilder trailing: () -> Trailing) {
        self.title = title
        self.trailing = trailing()
    }

    private var heading: some View {
        Text(title)
            .font(.headline)
            .foregroundStyle(Color.qf(.textPrimary))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: 8) {
            heading
            trailing
        }
    }

    var body: some View {
        Group {
            // Accessibility sizes prefer reading order over horizontal density,
            // even on a wide iPad. Regular sizes use the actual available width.
            if dynamicTypeSize.isAccessibilitySize {
                stacked
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        heading.fixedSize(horizontal: true, vertical: true)
                        Spacer(minLength: 0)
                        trailing.fixedSize(horizontal: true, vertical: false)
                    }
                    stacked
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
    }
}

private struct MembershipTermsCard: View {
    let account: VerifiedAccount
    @Environment(\.scenePhase) private var scene

    var body: some View {
        if scene == .active, let snapshot = MembershipTerms(account: account, at: Date()) {
            TimelineView(.explicit(snapshot.updates)) { _ in
                // Use the actual return time, not an earlier scheduled tick.
                let now = Date()
                if let terms = MembershipTerms(account: account, at: now) {
                    VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp2)) {
                        Label("会员有效期", systemImage: "calendar")
                            .font(.headline).accessibilityAddTraits(.isHeader)
                        Text("普通会员 · \(terms.standard.description)").font(.body)
                            .accessibilityIdentifier("membership.terms.standard")
                        Text("Pro 会员 · \(terms.pro.description)").font(.body)
                            .accessibilityIdentifier("membership.terms.pro")
                        Text("按上次核验结果显示，时间以本机时区为准。两项独立计时，续费后请重新核对。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
                    .panelCard()
                }
            }
        }
    }
}

struct PanelActions<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) { content }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: CGFloat(QFDesignTokens.sp3)) { content }
                        .fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: CGFloat(QFDesignTokens.sp3)) { content }
                }
            }
        }
        .multilineTextAlignment(.leading)
    }
}

extension View {
    func panelButtonStyle() -> some View {
        buttonStyle(.bordered)
            .controlSize(.large)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Insets, contrast and selection outline shared by touchable and read-only cards.
    func panelCard(selected: Bool = false) -> some View {
        modifier(PanelCardStyle(selected: selected))
    }
}

private struct PanelCardStyle: ViewModifier {
    let selected: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CGFloat(QFDesignTokens.rCard), style: .continuous)
        let line = Color.qf(contrast == .increased ? .textSecondary : .lineDefault)
        let fade = Animation.easeOut(duration: Double(QFDesignTokens.d2Ms) / 1000)
        return content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(CGFloat(QFDesignTokens.sp3))
            .background(Color.qf(.surface1), in: shape)
            .overlay {
                shape.strokeBorder(line, lineWidth: 1)
                    .allowsHitTesting(false)
            }
            .overlay {
                // Inherit the root's verified accent. Fade only the stroke, never
                // contents, layout, the focus target or the system toggle itself.
                shape.strokeBorder(.tint, lineWidth: 2)
                    .opacity(selected ? 1 : 0)
                    .animation(reduceMotion ? nil : fade, value: selected)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
    }
}

private struct SectionLabel: View {
    let section: AppSection
    @EnvironmentObject private var account: AccountPresentation
    @EnvironmentObject private var appearance: AppearancePresentation

    var body: some View {
        let active = appearance.visible(account, at: Date()).obsidian
        let variants: [AppSection: String] = [.settings: "gearshape.fill", .files: "folder.fill", .membership: "star.fill", .signIn: "person.crop.circle.fill"]
        Label(section.title, systemImage: active ? variants[section, default: section.symbol] : section.symbol)
    }
}

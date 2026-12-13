import SwiftUI
import QFRemoteAppleCore

struct PadProfessionalWorkspace: View {
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @EnvironmentObject private var account: AccountPresentation
    @State private var showsFiles = false
    @State private var focus: Slot = .a
    @FocusState private var keyboardFocus: Slot?

    private enum Slot: String, CaseIterable { case a = "A", b = "B" }
    private var verifiedPro: Bool {
        account.account?.effectiveTier(at: Date()) == .pro
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("iPad 工作台").font(.title.bold())
                Text("本机布局，未接远端。").foregroundStyle(.secondary)
                if verifiedPro {
                    // 大字号（辅助功能字号）下分段控件易截断，改菜单式并纵向堆叠（见下方布局分支）。
                    if dynamicTypeSize.isAccessibilitySize {
                        Picker("本机聚焦", selection: $focus) {
                            ForEach(Slot.allCases, id: \.self) { Text("目标 \($0.rawValue)").tag($0) }
                        }.pickerStyle(.menu)
                    } else {
                        Picker("本机聚焦", selection: $focus) {
                            ForEach(Slot.allCases, id: \.self) { Text("目标 \($0.rawValue)").tag($0) }
                        }.pickerStyle(.segmented)
                    }
                    HStack {
                        Button("聚焦目标 A") { focus = .a; keyboardFocus = .a }
                            .keyboardShortcut("1", modifiers: .command)
                        Button("聚焦目标 B") { focus = .b; keyboardFocus = .b }
                            .keyboardShortcut("2", modifiers: .command)
                    }.font(.footnote)
                    if widthClass == .regular && !dynamicTypeSize.isAccessibilitySize {
                        HStack(alignment: .top) { slot(.a); slot(.b) }
                    } else {
                        VStack(alignment: .leading) { slot(.a); slot(.b) }
                    }
                } else {
                    Text("双目标需经服务端确认 Pro；没有可用会话时不会显示在连接中。")
                    slot(.a)
                }
                Toggle("显示本机文件面板", isOn: $showsFiles)
                    .keyboardShortcut("f", modifiers: [.command, .shift])
                if showsFiles { SystemIntegrationPanel() }
                FeedbackLabel(level: .warning,
                              text: "NOT_IMPLEMENTED：Apple Pencil 标注、真实外接屏输出、系统 PiP、远端键鼠、两个实时被控端。")
            }.padding()
        }
    }

    private func slot(_ slot: Slot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("目标 \(slot.rawValue)").font(.headline)
            FeedbackLabel(level: .info, text: "没有已验证的会话")
            if focus == slot && verifiedPro {
                Label("当前本机焦点", systemImage: "checkmark.circle.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.primary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .focusable(verifiedPro)
        .focused($keyboardFocus, equals: slot)
        .onTapGesture { if verifiedPro { focus = slot; keyboardFocus = slot } }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("目标 \(slot.rawValue)，没有已验证的会话\(focus == slot && verifiedPro ? "，当前本机焦点" : "")")
        .accessibilityHint(verifiedPro ? "点按或用 Command 加数字键切换本机焦点" : "")
        .accessibilityAddTraits(verifiedPro ? .isButton : [])
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(keyboardFocus == slot ? Color.accentColor : (focus == slot && verifiedPro ? Color.primary.opacity(0.65) : Color.secondary.opacity(0.22)),
                              lineWidth: (keyboardFocus == slot || (focus == slot && verifiedPro)) ? 2 : 1)
                .allowsHitTesting(false)
        }
    }
}

/// 四级界面反馈（成功/提示/警告/错误）：语义色 + 图标 + 级别文案，不只靠颜色区分。
/// 与网页 Toast 的 ok/info/warn/err 同口径；Apple 端暂无自动消失的 Toast，
/// 时长分级（网页 4/4/6/8 秒）在此不适用，横幅常驻至状态改变。
enum FeedbackLevel {
    case success, info, warning, error
    var title: String {
        switch self {
        case .success: return "成功"
        case .info: return "提示"
        case .warning: return "警告"
        case .error: return "错误"
        }
    }
    var symbol: String {
        switch self {
        case .success: return "checkmark.circle.fill"
        case .info: return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error: return "xmark.octagon.fill"
        }
    }
    var color: Color {
        switch self {
        case .success: return .green
        case .info: return .blue
        case .warning: return .orange
        case .error: return .red
        }
    }
}

struct FeedbackLabel: View {
    let level: FeedbackLevel
    let text: String
    var body: some View {
        Label {
            Text(text)
        } icon: {
            Image(systemName: level.symbol).foregroundStyle(level.color)
        }
        .font(.footnote)
        .accessibilityLabel("\(level.title)：\(text)")
    }
}

import SwiftUI
import QFRemoteAppleCore

struct PadProfessionalWorkspace: View {
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @EnvironmentObject private var account: AccountPresentation
    @State private var showsFiles = false
    @State private var focus: Slot = .a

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
                    Picker("本机聚焦", selection: $focus) {
                        ForEach(Slot.allCases, id: \.self) { Text("目标 \($0.rawValue)").tag($0) }
                    }.pickerStyle(.segmented)
                    if widthClass == .regular && !dynamicTypeSize.isAccessibilitySize {
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .top) {
                                slot(.a).frame(minWidth: 220)
                                slot(.b).frame(minWidth: 220)
                            }
                            VStack(alignment: .leading) { slot(.a); slot(.b) }
                        }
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
                Text("NOT_IMPLEMENTED：Apple Pencil 标注、真实外接屏输出、系统 PiP、远端键鼠、两个实时被控端。")
                    .font(.footnote).foregroundStyle(.secondary)
            }.padding()
        }
    }

    private func slot(_ slot: Slot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("目标 \(slot.rawValue)").font(.headline)
            Text("没有已验证的会话").foregroundStyle(.secondary)
            if focus == slot && verifiedPro {
                Label("当前本机焦点", systemImage: "checkmark.circle.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.primary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(focus == slot && verifiedPro ? Color.primary.opacity(0.65) : Color.secondary.opacity(0.22),
                              lineWidth: focus == slot && verifiedPro ? 2 : 1)
                .allowsHitTesting(false)
        }
    }
}

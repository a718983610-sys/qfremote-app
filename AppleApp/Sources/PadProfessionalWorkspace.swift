import SwiftUI
import QFRemoteAppleCore

struct PadProfessionalWorkspace: View {
    let openRemote: () -> Void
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
                VStack(alignment: .leading, spacing: 8) {
                    Text("单设备远控").font(.headline).accessibilityAddTraits(.isHeader)
                    Text("从设备列表选择在线设备，进入独立会话。")
                        .font(.subheadline).foregroundStyle(.secondary)
                    Button(action: openRemote) {
                        Label("打开远控设备列表", systemImage: "display")
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("workspace.openRemote")
                }
                Divider()
                Text("双目标布局预览").font(.headline).accessibilityAddTraits(.isHeader)
                Text("以下卡片仅在本机预览布局，不会建立第二个会话。")
                    .font(.footnote).foregroundStyle(.secondary)
                if verifiedPro {
                    focusPicker
                    if widthClass == .regular && !dynamicTypeSize.isAccessibilitySize {
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .top, spacing: 12) {
                                slot(.a).frame(minWidth: 220)
                                slot(.b).frame(minWidth: 220)
                            }
                            stackedSlots
                        }
                    } else {
                        stackedSlots
                    }
                } else {
                    Text("双目标需经服务端确认 Pro；没有可用会话时不会显示在连接中。")
                    slot(.a)
                }
                Toggle("显示本机文件面板", isOn: $showsFiles)
                    .keyboardShortcut("f", modifiers: [.command, .shift])
                if showsFiles { SystemIntegrationPanel() }
                Text("工作台暂不支持 Apple Pencil 标注、外接屏输出、画中画、远端键鼠或双目标实时连接。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .frame(maxWidth: 900, alignment: .leading)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle("iPad 工作台")
        .navigationBarTitleDisplayMode(.inline)
        .textFieldStyle(.roundedBorder)
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder private var focusPicker: some View {
        let picker = Picker("本机聚焦", selection: $focus) {
            ForEach(Slot.allCases, id: \.self) { Text("目标 \($0.rawValue)").tag($0) }
        }
        if dynamicTypeSize.isAccessibilitySize {
            PanelHeading("本机聚焦") { picker.pickerStyle(.menu) }
        } else {
            picker.pickerStyle(.segmented)
        }
    }

    private var stackedSlots: some View {
        VStack(alignment: .leading, spacing: 12) { slot(.a); slot(.b) }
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
        .panelCard(selected: focus == slot && verifiedPro)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(focus == slot && verifiedPro ? .isSelected : [])
    }
}

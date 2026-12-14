import SwiftUI
import AppleClientServices

struct PadProfessionalWorkspace: View {
    let openRemote: () -> Void
    @EnvironmentObject private var account: AccountPresentation
    @Environment(\.scenePhase) private var scene

    var body: some View {
        let now = Date()
        let review = WorkspaceReview(account: account.account, checking: account.busy, at: now)
        TimelineView(.explicit(scene == .active ? review.redrawDates : [now])) { _ in
            // A suspended scene may have missed both deadlines. Re-evaluate the
            // wall clock on redraw, rather than trusting an old scheduled date.
            let current = WorkspaceReview(account: account.account, checking: account.busy, at: Date())
            WorkspaceContent(openRemote: openRemote, review: current)
                .id(current.panelIdentity)
        }
    }
}

private struct WorkspaceContent: View {
    let openRemote: () -> Void
    let review: WorkspaceReview
    @State private var showsFiles = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("单设备远控").font(.headline).accessibilityAddTraits(.isHeader)
                    Text("从设备列表选择在线设备，进入独立会话。")
                        .font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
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
                    .fixedSize(horizontal: false, vertical: true)
                // Reset only the preview focus on a change of Pro eligibility.
                // The file pane belongs to the session, not to the membership tier.
                WorkspacePreview(review: review)
                    .id(review.previewDeadline)
                Toggle("显示本机文件面板", isOn: $showsFiles)
                    .keyboardShortcut("f", modifiers: [.command, .shift])
                    .disabled(review.phase == .checking || review.phase == .expired)
                if showsFiles, review.phase != .checking, review.phase != .expired {
                    SystemIntegrationPanel()
                }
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
}

private struct WorkspacePreview: View {
    let review: WorkspaceReview
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var focus: Slot = .a

    private enum Slot: String, CaseIterable { case a = "A", b = "B" }
    private var verifiedPro: Bool { review.phase == .pro }

    var body: some View {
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
            if let notice = review.phase.notice {
                Text(notice)
                    .font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.previewStatus")
            }
            slot(.a)
        }
    }

    private var focusPicker: some View {
        // A regular size class can still contain a narrow Split View detail pane.
        // Let the segmented control report its intrinsic width, then fall back
        // to a labeled menu that can move underneath its title.
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                focusMenu
            } else {
                ViewThatFits(in: .horizontal) {
                    Picker("本机聚焦", selection: $focus) {
                        focusOptions
                    }
                    .pickerStyle(.segmented)
                    .fixedSize(horizontal: true, vertical: false)
                    focusMenu
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var focusMenu: some View {
        PanelHeading("本机聚焦") {
            Picker("本机聚焦", selection: $focus) {
                focusOptions
            }
            .pickerStyle(.menu)
            .accessibilityLabel("本机聚焦")
        }
    }

    private var focusOptions: some View {
        ForEach(Slot.allCases, id: \.self) { Text("目标 \($0.rawValue)").tag($0) }
    }

    private var stackedSlots: some View {
        VStack(alignment: .leading, spacing: 12) { slot(.a); slot(.b) }
    }

    private func slot(_ slot: Slot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("目标 \(slot.rawValue)").font(.headline)
            Text("没有已验证的会话")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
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

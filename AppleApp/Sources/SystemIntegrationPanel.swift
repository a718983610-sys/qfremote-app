import SwiftUI
import UniformTypeIdentifiers
import AppleClientServices

struct SystemIntegrationPanel: View {
    @State private var picking = false
    @State private var selected: String?
    @State private var pickError = ""
    @State private var clipboardDraft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("本机文件").font(.headline)
            PanelActions {
                Button { picking = true } label: {
                    Label("从文件 App 选择", systemImage: "folder").frame(minHeight: 44)
                }
            }
            if let selected { Text("已选：\(selected)。未读取内容，未上传。") }
            if !pickError.isEmpty { Text(pickError).foregroundStyle(.secondary) }
            Text("远端列表、上传与下载：NOT_IMPLEMENTED（无已验证的会话文件通道）。")
            Divider()
            Text("本机剪贴板预览").font(.headline)
            Text("只在你点系统粘贴按钮时读取文字；不会自动同步到其他设备。")
            TextField("本机草稿", text: $clipboardDraft, axis: .vertical)
                .lineLimit(2...5)
            PanelActions {
                PasteButton(payloadType: String.self) { values in
                    if let value = values.first { clipboardDraft = String(value.prefix(8192)) }
                }
                .frame(minHeight: 44)
                if !clipboardDraft.isEmpty {
                    ShareLink(item: clipboardDraft) {
                        Label("用系统分享文字", systemImage: "square.and.arrow.up").frame(minHeight: 44)
                    }
                }
            }
            Text("远端剪贴板和从其他 App 接收分享：NOT_IMPLEMENTED。冲突策略为明确确认替换，不静默覆盖。")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.data], allowsMultipleSelection: false) { result in
            switch result {
            case let .success(urls):
                selected = urls.first?.lastPathComponent
                pickError = ""
            case .failure:
                selected = nil
                pickError = "未能读取选中文件。"
            }
        }
    }
}

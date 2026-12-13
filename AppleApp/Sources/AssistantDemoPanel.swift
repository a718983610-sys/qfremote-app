import SwiftUI
import AppleClientServices

struct AssistantDemoPanel: View {
    @State private var consent = false
    @State private var draft = ""
    @State private var reply: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("演示数据，真实 AI 未接入").font(.headline).accessibilityAddTraits(.isHeader)
            Text("授权只允许本机用固定模板演示，不会上传，也不会操作设备。")
            Toggle("允许本机演示", isOn: $consent)
            if consent {
                Text("可以试试「如何连接」或「隐私说明」。")
                    .font(.footnote).foregroundStyle(.secondary)
                TextField("输入问题", text: $draft, axis: .vertical)
                    .lineLimit(2...5)
                    .onChange(of: draft) { _ in reply = nil }
                Button("生成本机演示") {
                    reply = (try? AssistantDemo.answer(String(draft.prefix(600)), locallyAuthorized: consent))?.reply
                }
                .panelButtonStyle()
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if let reply {
                    Text(reply)
                        .fixedSize(horizontal: false, vertical: true)
                        .panelCard()
                }
            }
        }
        .onChange(of: consent) { permitted in
            if !permitted { draft = ""; reply = nil }
        }
    }
}

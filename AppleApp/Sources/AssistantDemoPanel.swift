import SwiftUI
import AppleClientServices

struct AssistantDemoPanel: View {
    @State private var consent = false
    @State private var draft = ""
    @State private var reply: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("演示数据，真实 AI 未接入").font(.headline)
            Text("授权只允许本机用固定模板演示，不会上传，也不会操作设备。")
            Toggle("允许本机演示", isOn: $consent)
            if consent {
                TextField("试试「如何连接」或「隐私说明」", text: $draft)
                Button("生成本机演示") {
                    reply = (try? AssistantDemo.answer(String(draft.prefix(600)), locallyAuthorized: consent))?.reply
                }
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if let reply { Text(reply) }
            }
        }
        .onChange(of: consent) { permitted in
            if !permitted { draft = ""; reply = nil }
        }
    }
}

import SwiftUI

/// Until an approved online service is connected, offer local help only.
/// There is no composer, draft, consent simulation or generated answer here.
struct AssistantDemoPanel: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                Label("本机演示 · 在线助手未接入", systemImage: "bubble.left")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Text("这里只提供内置帮助，不会发送问题、申请设备授权或代你操作设备。")
                    .foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .panelCard()
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("assistant.unavailable")

            Text("本机帮助").font(.headline).accessibilityAddTraits(.isHeader)
            DisclosureGroup {
                Text("在「远控」页刷新设备列表。只有身份和在线状态都已确认的设备可选。看不到设备时，请核对两端登录的账号和设备的网络状态。")
                    .fixedSize(horizontal: false, vertical: true)
            } label: {
                Text("为什么找不到设备？")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
            }
            .panelCard()
            .accessibilityIdentifier("assistant.localHelp.devices")

            DisclosureGroup {
                Text("这里显示的是应用内置说明，不是 AI 回复。查看说明不会上传内容，也不会连接或操作远端设备。")
                    .fixedSize(horizontal: false, vertical: true)
            } label: {
                Text("本机帮助如何使用我的数据？")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minHeight: 44)
            }
            .panelCard()
            .accessibilityIdentifier("assistant.localHelp.privacy")
        }
        .multilineTextAlignment(.leading)
    }
}

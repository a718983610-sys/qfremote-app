import SwiftUI
import MetalKit
import QFRemoteAppleRemoteCore
import AppleClientServices

struct RemotePanel: View {
    let assembly: LiveRemoteAssembly?
    @State private var inputMode = "触控"
    @EnvironmentObject private var account: AccountPresentation

    @ViewBuilder var body: some View {
        let contract = ProductSessionContract.bundled
        if contract.permitsLegacyRemoteFlow {
            legacyPreview
        } else {
            VStack(alignment: .leading, spacing: 12) {
                Text("远程会话").font(.headline).accessibilityAddTraits(.isHeader)
                Text(contract == .productSessionV1
                     ? "当前构建的远程会话服务尚未接入，不会改用旧连接。"
                     : "无法确认远程会话配置，本次不会连接设备。")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var legacyPreview: some View {
        let phase = RemotePresentationPhase(core: assembly?.session.state ?? .idle)
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(label(phase)).font(.headline)
                Spacer()
                Text("FPS 未测 · 延迟未测").font(.footnote).foregroundStyle(.secondary)
            }
            ZStack {
                Color.black
                IdleMetalSurface().accessibilityHidden(true)
                Text("无已验证画面").foregroundStyle(.white).padding()
            }
            .frame(minHeight: 150, idealHeight: 180)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)
            Text(account.account == nil ? "连接需要先验证账号和设备。" : (assembly?.isLive == true ? "真实信令已配置；连接仍需已授权的远端会话及首帧证据。" : "信令端点未配置，当前为离线回退，不伪连接。")).font(.footnote)
            Picker("本地输入偏好", selection: $inputMode) {
                Text("触控").tag("触控")
                Text("键鼠").tag("键鼠")
            }.pickerStyle(.segmented)
            Text("偏好仅在本机预览，不向远端发送事件。").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func label(_ phase: RemotePresentationPhase) -> String {
        switch phase {
        case .disconnected: return "未连接"
        case .connecting: return "连接中"
        case .controlling: return "远控中"
        case .finishing: return "正在断开"
        }
    }
}

private struct IdleMetalSurface: UIViewRepresentable {
    func makeUIView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero, device: MTLCreateSystemDefaultDevice())
        view.isPaused = true
        view.isOpaque = false
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: MTKView, context: Context) {}
}

import Foundation
import QFRemoteAppleCore
import QFRemoteAppleRemoteCore
import QFRemoteAppleRemoteCoreAdapters

/// 真实装配（2026-12-13 父线接手豆包①）。
/// endpoint/会话走 Info.plist 配置（QFRemoteSignalingURL / QFRemoteSessionID），
/// 不硬编码密钥；配置缺失或非法时回退 OfflineRemoteAssembly，不伪连接。
/// 信令二进制消息按 Annex B 帧投递 RemoteVideoStreamSource；
/// 文本/控制消息语义由 RemoteSession 合同组装，本装配不编造。
struct LiveRemoteAssembly {
    let session: RemoteSession
    let frames: RealFramePipeline
    let isLive: Bool
    private let channel: WebSocketSignalingChannel?
    private let remoteSource: RemoteVideoStreamSource?

    init(bundle: Bundle = .main) {
        let urlString = bundle.object(forInfoDictionaryKey: "QFRemoteSignalingURL") as? String
        let sessionID = bundle.object(forInfoDictionaryKey: "QFRemoteSessionID") as? String
        if let urlString, let url = URL(string: urlString),
           url.scheme == "wss" || url.scheme == "ws",
           let sessionID, !sessionID.isEmpty {
            let channel = WebSocketSignalingChannel(sessionId: sessionID, url: url)
            let source = RemoteVideoStreamSource()
            channel.onMessage = { data in
                source.append(annexB: data,
                              presentationTimestampSeconds: Date().timeIntervalSince1970)
            }
            self.channel = channel
            self.remoteSource = source
            self.session = RemoteSession(channel: channel)
            self.frames = RealFramePipeline(source: source,
                                            decoder: VideoToolboxRealDecoder(),
                                            renderer: MetalRendererSkeleton())
            self.isLive = true
        } else {
            let offline = OfflineRemoteAssembly()
            self.channel = nil
            self.remoteSource = nil
            self.session = offline.session
            self.frames = offline.frames
            self.isLive = false
        }
    }

    /// 显式连接：只在账号/设备已授权后由 UI 调用，装配本身不拨号。
    func connect() async throws {
        guard isLive, let channel else { throw RemoteSessionError.transportUnavailable }
        try await channel.connect()
    }

    func disconnect() { channel?.disconnect() }
}

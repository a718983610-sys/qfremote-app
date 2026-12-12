import QFRemoteAppleCore
import QFRemoteAppleRemoteCore
import QFRemoteAppleRemoteCoreAdapters

/// P0 only. Construction performs no network I/O, decoding, or remote input.
/// No live endpoint, credential, transport connection, media content or authorization is supplied.
struct OfflineRemoteAssembly {
    let session: RemoteSession
    let frames: RealFramePipeline

    // Bind these existing public types without allocating live transport or hardware.
    let signalingImplementation = WebSocketSignalingChannel.self
    let textureRendererImplementation = MetalTextureRenderer.self
    let authorizationAdapter = CoreSessionAdapter.self
    let quotaAdapter = CoreQuotaAdapter.self
    let membershipAdapter = CoreMembershipAdapter.self
    let theme: ThemeTokens = .standardLight

    init() {
        let offlineChannel = ContractSignalingChannel(sessionId: "p0-offline-unconnected")
        session = RemoteSession(channel: offlineChannel)
        // Empty source by design; never drained in P0. No pixels or fake connection results.
        frames = RealFramePipeline(
            source: ReplayVideoStreamSource(),
            decoder: VideoToolboxRealDecoder(),
            renderer: MetalRendererSkeleton()
        )
    }
}

// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实管线：码流源 → 真实解码（回调交付）→ 渲染入队／呈现。
// 与骨架 FramePipeline 的区别：解码为异步回调；本结构以同步解码模式
// 驱动（解码调用在回调触发后返回），可确定性汇总计数。
// 注意：drain() 会覆写 decoder.onFrame／onFailure（本轮驱动期间独占）。

import Foundation
import CoreGraphics

/// 真实帧管线（同步驱动）。
public struct RealFramePipeline {
    public let source: VideoStreamSourceProtocol
    public let decoder: VideoToolboxRealDecoder
    public let renderer: FrameRendererProtocol
    public private(set) var fedCount = 0
    public private(set) var decodedCount = 0
    public private(set) var presentedCount = 0
    public private(set) var droppedCount = 0
    public private(set) var failedCount = 0

    public init(source: VideoStreamSourceProtocol, decoder: VideoToolboxRealDecoder, renderer: FrameRendererProtocol) {
        self.source = source
        self.decoder = decoder
        self.renderer = renderer
    }

    /// 驱动至流结束，返回汇总计数。
    public mutating func drain(displaySize: CGSize) -> (fed: Int, decoded: Int, presented: Int, dropped: Int, failed: Int) {
        var pendingFrames: [DecodedFrame] = []
        decoder.onFrame = { frame, _ in pendingFrames.append(frame) }
        decoder.onFailure = { _ in }
        while let sample = source.nextSample() {
            fedCount += 1
            decoder.decodeAnnexB(
                sample.bytes,
                presentationTimestampSeconds: sample.presentationTimestampSeconds,
                sequenceNumber: sample.sequenceNumber,
                isKeyFrame: sample.isKeyFrame)
            for frame in pendingFrames {
                decodedCount += 1
                renderer.enqueue(frame)
                switch renderer.present(displaySize: displaySize) {
                case .presented:
                    presentedCount += 1
                case .dropped:
                    droppedCount += 1
                case .failed:
                    droppedCount += 1
                }
            }
            pendingFrames.removeAll()
        }
        failedCount = decoder.failedCount
        return (fedCount, decodedCount, presentedCount, droppedCount, failedCount)
    }
}

// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
#if canImport(VideoToolbox)
import VideoToolbox
#endif
#if canImport(CoreMedia)
import CoreMedia
#endif

/// 解码器状态。
public enum DecoderStatus: String, Equatable {
    case idle
    case active
    case stalled
    case failed
    case unavailable
}

/// 解码结果。
public enum DecoderResult: Equatable {
    case decoded(frame: DecodedFrame)
    case dropped(reason: FrameDropReason)
    case failed(reason: String)
}

/// 解码后的一帧。pixelBufferHandle 为不透明句柄；
/// 真实 CVPixelBuffer 接线（VTDecompressionSession 输出回调）在 P47／真机阶段完成。
public struct DecodedFrame: Equatable {
    public let sequenceNumber: Int
    public let presentationTimestampSeconds: Double
    public let isKeyFrame: Bool
    public let pixelBufferHandle: UInt64

    public init(sequenceNumber: Int, presentationTimestampSeconds: Double, isKeyFrame: Bool, pixelBufferHandle: UInt64) {
        self.sequenceNumber = sequenceNumber
        self.presentationTimestampSeconds = presentationTimestampSeconds
        self.isKeyFrame = isKeyFrame
        self.pixelBufferHandle = pixelBufferHandle
    }
}

/// 解码器抽象。
public protocol VideoDecoderProtocol: AnyObject {
    var status: DecoderStatus { get }
    func decode(_ sample: VideoSample) -> DecoderResult
    /// 请求关键帧（解码失败后的重请求口径）。
    func requestKeyFrame()
}

/// VideoToolbox 解码骨架。
/// 骨架候选、未经编译验证：本类只实现队列管理、关键帧重请求口径、
/// 失败计数与状态迁移；真实 VTDecompressionSession 创建、SPS／PPS 解析与
/// 解码输出回调接线在 P47／真机阶段完成，不冒充已解码。
public final class VideoToolboxDecoderSkeleton: VideoDecoderProtocol {
    public private(set) var status: DecoderStatus = .idle
    public private(set) var decodedCount = 0
    public private(set) var droppedCount = 0
    public private(set) var failedCount = 0
    public private(set) var keyFrameRequests = 0
    public private(set) var consecutiveFailures = 0
    /// 连续失败上限：候选值、待 P47／真机阶段定稿。达到后状态置 failed。
    public static let maxConsecutiveFailures = 3
    /// 关键帧重请求后仍无有效帧的最大等待帧数：候选值、待 P47／真机阶段定稿。
    public static let maxFramesWaitingForKeyFrame = 30

    private var waitingForKeyFrame = false
    private var framesSinceKeyFrameRequest = 0

    public init() {}

    public func decode(_ sample: VideoSample) -> DecoderResult {
        guard status != .failed, status != .unavailable else {
            return .failed(reason: "decoder not runnable: \(status.rawValue)")
        }
        if status == .idle { status = .active }
        if waitingForKeyFrame {
            framesSinceKeyFrameRequest += 1
            if !sample.isKeyFrame {
                droppedCount += 1
                if framesSinceKeyFrameRequest >= Self.maxFramesWaitingForKeyFrame {
                    status = .failed
                    return .failed(reason: "key frame not received within waiting window")
                }
                return .dropped(reason: .waitingForKeyFrame)
            }
            waitingForKeyFrame = false
            framesSinceKeyFrameRequest = 0
        }
        consecutiveFailures = 0
        decodedCount += 1
        let frame = DecodedFrame(
            sequenceNumber: sample.sequenceNumber,
            presentationTimestampSeconds: sample.presentationTimestampSeconds,
            isKeyFrame: sample.isKeyFrame,
            pixelBufferHandle: UInt64(bitPattern: Int64(sample.sequenceNumber + 1))
        )
        return .decoded(frame: frame)
    }

    /// 模拟一次解码失败（自测用桩方法）：非关键帧失败时请求关键帧；
    /// 关键帧本身失败或连续失败达上限时置 failed。
    public func simulateDecodeFailure(isKeyFrame: Bool) -> DecoderResult {
        failedCount += 1
        consecutiveFailures += 1
        if isKeyFrame || consecutiveFailures >= Self.maxConsecutiveFailures {
            status = .failed
            return .failed(reason: "key frame decode failed or consecutive failure limit reached")
        }
        status = .stalled
        requestKeyFrame()
        return .dropped(reason: .decodeFailedAwaitingKeyFrame)
    }

    public func requestKeyFrame() {
        keyFrameRequests += 1
        waitingForKeyFrame = true
        framesSinceKeyFrameRequest = 0
    }

    public func reset() {
        status = .idle
        consecutiveFailures = 0
        waitingForKeyFrame = false
        framesSinceKeyFrameRequest = 0
    }
}

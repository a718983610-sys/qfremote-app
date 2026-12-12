// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
import CoreGraphics

/// 管线环节。
public enum PipelineStage: String, Equatable, CaseIterable {
    case source
    case decode
    case queue
    case render
}

/// 管线环节状态（逐环节三态记账用）。
public enum PipelineStageState: String, Equatable {
    case idle
    case active
    case stalled
    case failed
}

/// 管线单步结果。
public enum PipelineStepResult: Equatable {
    case presented(frameSequenceNumber: Int)
    case dropped(reason: FrameDropReason)
    case failed(reason: String)
    case streamEnded
}

/// 帧管线：码流源 → 解码 → 队列 → 渲染。
/// 骨架候选、未经编译验证：本结构只驱动骨架环节并记账；
/// 真实解码与真实渲染未接线，环节计数不冒充真实帧率／延迟。
public struct FramePipeline {
    public let source: VideoStreamSourceProtocol
    public let decoder: VideoDecoderProtocol
    public let renderer: FrameRendererProtocol
    public private(set) var stageStates: [PipelineStage: PipelineStageState] = [
        .source: .idle, .decode: .idle, .queue: .idle, .render: .idle,
    ]
    public private(set) var fedCount = 0
    public private(set) var decodedCount = 0
    public private(set) var presentedCount = 0
    public private(set) var droppedCount = 0
    public private(set) var failedCount = 0

    public init(source: VideoStreamSourceProtocol, decoder: VideoDecoderProtocol, renderer: FrameRendererProtocol) {
        self.source = source; self.decoder = decoder; self.renderer = renderer
    }

    /// 单步：取一帧 → 解码 → 渲染。返回本步结算结果。
    public mutating func step(displaySize: CGSize) -> PipelineStepResult {
        guard let sample = source.nextSample() else {
            stageStates[.source] = .idle
            return .streamEnded
        }
        fedCount += 1
        stageStates[.source] = .active
        switch decoder.decode(sample) {
        case let .decoded(frame):
            decodedCount += 1
            stageStates[.decode] = .active
            stageStates[.queue] = .active
            renderer.enqueue(frame)
            switch renderer.present(displaySize: displaySize) {
            case let .presented(sequence):
                presentedCount += 1
                stageStates[.render] = .active
                return .presented(frameSequenceNumber: sequence)
            case let .dropped(reason):
                droppedCount += 1
                stageStates[.render] = .stalled
                return .dropped(reason: reason)
            case let .failed(reason):
                failedCount += 1
                stageStates[.render] = .failed
                return .failed(reason: reason)
            }
        case let .dropped(reason):
            droppedCount += 1
            stageStates[.decode] = .stalled
            return .dropped(reason: reason)
        case let .failed(reason):
            failedCount += 1
            stageStates[.decode] = .failed
            return .failed(reason: reason)
        }
    }

    /// 驱动至流结束，返回汇总计数（合成自测用）。
    public mutating func drain(displaySize: CGSize) -> (fed: Int, decoded: Int, presented: Int, dropped: Int, failed: Int) {
        while true {
            if case .streamEnded = step(displaySize: displaySize) { break }
        }
        return (fedCount, decodedCount, presentedCount, droppedCount, failedCount)
    }
}

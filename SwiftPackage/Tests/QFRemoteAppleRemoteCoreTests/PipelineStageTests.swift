// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选测试，未经编译验证；全部测试方法 NOT_RUN（本机无 Swift 工具链，
// swift／swiftc／xcodebuild 均不存在，测试进程从未建立）。静态阅读不等于执行结果。
// 下列计数均为源码静态登记的预期值，未执行；真实执行须待 P47 CI 构建链。
import XCTest
@testable import QFRemoteAppleRemoteCore

/// 管线环节自测：合成码流驱动 W1–W3 管线。
/// 覆盖计数：6 个方法，0 执行，6 NOT_RUN。
/// 帧率／延迟数字一律标注「合成环境、非真机、未经编译验证」；本文件不声称任何实测帧率／延迟。
final class PipelineStageTests: XCTestCase {
    private let displaySize = CGSize(width: 384, height: 216)

    func testSyntheticStream_DrainCounts() {
        // 合成环境、非真机、未经编译验证：合成源 600 帧（名义 60 fps 合成节拍，每 60 帧一关键帧）。
        // 预期：喂入 600、解码 600、呈现 600、丢弃 0、失败 0（骨架记账预期，未执行）。
        var pipeline = FramePipeline(
            source: SyntheticVideoStreamSource(totalFrames: 600, keyFrameInterval: 60),
            decoder: VideoToolboxDecoderSkeleton(),
            renderer: MetalRendererSkeleton())
        let counts = pipeline.drain(displaySize: displaySize)
        XCTAssertEqual(counts.fed, 600)
        XCTAssertEqual(counts.decoded, 600)
        XCTAssertEqual(counts.presented, 600)
        XCTAssertEqual(counts.dropped, 0)
        XCTAssertEqual(counts.failed, 0)
    }
    func testDecodeFailure_NonKeyFrame_RequestsKeyFrame() {
        let decoder = VideoToolboxDecoderSkeleton()
        let result = decoder.simulateDecodeFailure(isKeyFrame: false)
        XCTAssertEqual(decoder.keyFrameRequests, 1)
        XCTAssertEqual(decoder.status, .stalled)
        if case .dropped(let reason) = result {
            XCTAssertEqual(reason, .decodeFailedAwaitingKeyFrame)
        } else {
            XCTFail("expected dropped awaiting key frame")
        }
    }
    func testDecodeFailure_KeyFrame_FailsDecoder() {
        let decoder = VideoToolboxDecoderSkeleton()
        let result = decoder.simulateDecodeFailure(isKeyFrame: true)
        XCTAssertEqual(decoder.status, .failed)
        if case .failed = result { } else {
            XCTFail("expected failed")
        }
    }
    func testDecodeFailure_ThreeConsecutive_FailsDecoder() {
        let decoder = VideoToolboxDecoderSkeleton()
        _ = decoder.simulateDecodeFailure(isKeyFrame: false)
        _ = decoder.simulateDecodeFailure(isKeyFrame: false)
        _ = decoder.simulateDecodeFailure(isKeyFrame: false)
        XCTAssertEqual(decoder.status, .failed)
    }
    func testRendererBacklog_KeepNewDropsOldest() {
        // 积压上限 2 帧（候选值）：3 帧在一次呈现节拍前连续入队，
        // 丢最旧 1 帧，呈现最新 1 帧。
        // 注：旧实现 render() 每调一次即呈现并清空积压，积压永远攒不到
        // 超限，droppedOldestCount 恒为 0——与本期望及 REPORT §三矛盾；
        // 接管 CI 第 5 轮改为入队／呈现分离，3 帧先入队再呈现一次。
        let renderer = MetalRendererSkeleton()
        // 分解成显式子表达式：原单行闭包内 $0 多次转义触发编译器
        // 类型检查超时（Xcode 16.4 实测）；数值与原式逐项一致。
        let frames: [DecodedFrame] = (0..<3).map { index in
            let timestampSeconds = Double(index) / 60.0
            let handle = UInt64(index + 1)
            return DecodedFrame(sequenceNumber: index, presentationTimestampSeconds: timestampSeconds, isKeyFrame: index == 0, pixelBufferHandle: handle)
        }
        for frame in frames { renderer.enqueue(frame) }
        XCTAssertEqual(renderer.droppedOldestCount, 1)
        let last = renderer.present(displaySize: displaySize)
        if case let .presented(sequence) = last {
            XCTAssertEqual(sequence, 2)
        } else {
            XCTFail("expected presented")
        }
    }
    func testStaleFrame_IsStaleBeyond30Seconds() {
        // 合同 V2 §十：正常缓存画面最大新鲜度 30 秒。
        XCTAssertTrue(MetalRendererSkeleton.isStale(frameTimestampSeconds: 0, nowSeconds: 31))
        XCTAssertFalse(MetalRendererSkeleton.isStale(frameTimestampSeconds: 0, nowSeconds: 30))
    }
}

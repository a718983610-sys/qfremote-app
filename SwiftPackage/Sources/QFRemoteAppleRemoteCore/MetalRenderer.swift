// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
import CoreGraphics
#if canImport(Metal)
import Metal
#endif

/// 画面填充模式。
public enum FillMode: String, Equatable, CaseIterable {
    /// 等比缩放、完整显示、留黑边。
    case aspectFit
    /// 等比缩放、填满显示、裁剪溢出。
    case aspectFill
    /// 非等比拉伸填满（画面比例改变）。
    case stretch
}

/// 渲染器状态。
public enum RendererStatus: String, Equatable {
    case idle
    case active
    case stalled
    case failed
    case unavailable
}

/// 丢帧原因。
public enum FrameDropReason: String, Equatable {
    /// 等待关键帧期间丢弃非关键帧。
    case waitingForKeyFrame
    /// 解码失败、等待关键帧。
    case decodeFailedAwaitingKeyFrame
    /// 积压超限：保新弃旧，丢最旧帧。
    case backlogFullKeepNew
    /// 过期帧：超过合同 V2 §十正常缓存画面最大新鲜度 30 秒。
    case staleFrame
    /// 渲染器不可用。
    case rendererUnavailable
}

/// 渲染结果。
public enum RenderResult: Equatable {
    case presented(frameSequenceNumber: Int)
    case dropped(reason: FrameDropReason)
    case failed(reason: String)
}

/// 渲染器抽象。
/// 入队与呈现分离（P38 接管 CI 第 5 轮修订）：`enqueue` 只入队并执行积压
/// 超限保新弃旧；`present` 为一次呈现节拍，呈现最新帧、其余排队帧按被
/// 新帧取代记账丢弃。分离前 render() 每调一次即呈现并清空积压，积压永
/// 远攒不到超限，`while backlog.count > max` 是死代码——与 REPORT §三
/// 「超限丢最旧帧」及 backlog 测试期望矛盾，且与 600 帧稳态 0 丢弃的
/// 管线测试期望互斥；分离后连续入队 3 帧（一次节拍前到达）丢最旧 1 帧，
/// 稳态每帧一节拍则 0 丢弃，两测试期望同时成立。
public protocol FrameRendererProtocol: AnyObject {
    var fillMode: FillMode { get set }
    var status: RendererStatus { get }
    func enqueue(_ frame: DecodedFrame)
    func present(displaySize: CGSize) -> RenderResult
}

/// Metal 渲染管线骨架。
/// 骨架候选、未经编译验证：本类只实现丢帧与积压策略记账；
/// 真实纹理上传（CVMetalTextureCache）、管线状态对象与呈现节拍
/// （CADisplayLink）接线在 P47／真机阶段完成，不冒充已渲染。
public final class MetalRendererSkeleton: FrameRendererProtocol {
    public var fillMode: FillMode = .aspectFit
    public private(set) var status: RendererStatus = .idle
    public private(set) var presentedCount = 0
    public private(set) var droppedCount = 0
    public private(set) var droppedOldestCount = 0
    /// 渲染积压上限（帧数）：候选值、待 P47／真机阶段定稿。
    /// 适用条件：live 会话正常呈现时保新弃旧；积压超限丢最旧帧，不排队等旧帧。
    public static let maxBacklogFrames = 2

    private var backlog: [DecodedFrame] = []

    public init() {}

    /// 入队：只追加并执行积压超限保新弃旧；不呈现、不清空积压。
    public func enqueue(_ frame: DecodedFrame) {
        guard status != .failed, status != .unavailable else { return }
        if status == .idle { status = .active }
        backlog.append(frame)
        while backlog.count > Self.maxBacklogFrames {
            backlog.removeFirst()
            droppedOldestCount += 1
            droppedCount += 1
        }
    }

    /// 一次呈现节拍：呈现最新帧；其余排队帧已被新帧取代，按保新弃旧
    /// 记账丢弃（计入 droppedCount，不计入 droppedOldestCount——后者
    /// 只记入队超限逐出）。无帧可呈时返回 dropped(.rendererUnavailable)。
    public func present(displaySize: CGSize) -> RenderResult {
        guard status != .failed, status != .unavailable else {
            return .failed(reason: "renderer not runnable: \(status.rawValue)")
        }
        if status == .idle { status = .active }
        guard let latest = backlog.last else {
            return .dropped(reason: .rendererUnavailable)
        }
        let superseded = backlog.count - 1
        droppedCount += superseded
        backlog.removeAll()
        presentedCount += 1
        return .presented(frameSequenceNumber: latest.sequenceNumber)
    }

    /// 过期帧判定：帧龄超过合同 V2 §十正常缓存画面最大新鲜度 30 秒即丢弃。
    public static func isStale(frameTimestampSeconds: Double, nowSeconds: Double) -> Bool {
        nowSeconds - frameTimestampSeconds > ReconnectPolicy.cachedFrameMaxFreshnessSeconds
    }
}

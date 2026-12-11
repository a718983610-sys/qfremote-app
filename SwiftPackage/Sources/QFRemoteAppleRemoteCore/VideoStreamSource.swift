// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 码流来源种类。合成／回放码流源与将来真实码流源共用同一入口接口。
public enum VideoStreamKind: Equatable {
    case synthetic
    case replay
    case remote
}

/// 一帧码流样例。
public struct VideoSample: Equatable {
    public let sequenceNumber: Int
    public let isKeyFrame: Bool
    public let bytes: Data
    /// 显示时间戳（秒）。合成源的名义节拍不代表真实帧率。
    public let presentationTimestampSeconds: Double

    public init(sequenceNumber: Int, isKeyFrame: Bool, bytes: Data, presentationTimestampSeconds: Double) {
        self.sequenceNumber = sequenceNumber; self.isKeyFrame = isKeyFrame
        self.bytes = bytes; self.presentationTimestampSeconds = presentationTimestampSeconds
    }
}

/// 码流源抽象：合成／回放／真实三种来源共用同一入口接口。
public protocol VideoStreamSourceProtocol: AnyObject {
    var kind: VideoStreamKind { get }
    /// 取下一帧；返回 nil 表示流结束。
    func nextSample() -> VideoSample?
}

/// 合成码流源：按名义节拍生成样例帧，仅供 W4 合成自测使用。
/// 名义 60 fps 为合成节拍（合成环境、非真机、未经编译验证），不声称真实码流、不声称解码性能。
public final class SyntheticVideoStreamSource: VideoStreamSourceProtocol {
    public let kind: VideoStreamKind = .synthetic
    public let totalFrames: Int
    public let keyFrameInterval: Int
    /// 名义帧间隔（秒）：1／60，仅为合成节拍标注。
    public static let nominalFrameIntervalSeconds: Double = 1.0 / 60.0
    private var emitted = 0

    public init(totalFrames: Int = 600, keyFrameInterval: Int = 60) {
        self.totalFrames = totalFrames
        self.keyFrameInterval = keyFrameInterval
    }

    public func nextSample() -> VideoSample? {
        guard emitted < totalFrames else { return nil }
        let sequence = emitted
        emitted += 1
        let isKey = sequence % keyFrameInterval == 0
        let payload = Data(repeating: isKey ? 0x65 : 0x41, count: isKey ? 128 : 64)
        return VideoSample(
            sequenceNumber: sequence,
            isKeyFrame: isKey,
            bytes: payload,
            presentationTimestampSeconds: Double(sequence) * Self.nominalFrameIntervalSeconds
        )
    }
}

/// 回放码流源：以事先录制的码流文件回放驱动管线。
/// 空源 nextSample() 恒返回 nil（旧行为，保留作兼容）；
/// 文件源按 Annex B 接入单元切帧（P47 真实接线）。
public final class ReplayVideoStreamSource: VideoStreamSourceProtocol {
    public let kind: VideoStreamKind = .replay
    private var samples: [VideoSample] = []
    private var index = 0

    /// 空源（旧行为）：nextSample() 恒返回 nil。
    public init() {}

    /// 文件源：读取 Annex B .h264 文件，按接入单元切帧。
    /// bytes 为 Annex B 原样（起始码分隔），供 VideoToolboxRealDecoder.decodeAnnexB 使用。
    /// D02：关键帧只认 IDR（type 5），SPS 不再作关键帧证明；
    /// 不含 VCL 的单元不生成样本。
    public init(fileURL: URL, frameRate: Double = 60) throws {
        let data = try Data(contentsOf: fileURL)
        let units = AnnexBParser.accessUnits(data)
        let vclUnits = units.filter { nals in
            nals.contains(where: { let t = AnnexBParser.nalUnitType($0); return t == 1 || t == 5 })
        }
        samples = vclUnits.enumerated().map { (offset, nals) in
            let isKey = nals.contains { AnnexBParser.nalUnitType($0) == 5 }
            return VideoSample(
                sequenceNumber: offset,
                isKeyFrame: isKey,
                bytes: AnnexBParser.joinAnnexB(nals: nals),
                presentationTimestampSeconds: Double(offset) / frameRate)
        }
    }

    public func nextSample() -> VideoSample? {
        guard index < samples.count else { return nil }
        defer { index += 1 }
        return samples[index]
    }
}

/// 真实码流源骨架：将来真实被控端码流共用 SyntheticVideoStreamSource 的同一入口接口。
/// 骨架候选、未经编译验证：本类只保留接口形状，不连接任何真实被控端、真实桥服务。
public final class RemoteVideoStreamSource: VideoStreamSourceProtocol {
    public let kind: VideoStreamKind = .remote
    public init() {}
    public func nextSample() -> VideoSample? {
        // 未接线：真实码流源在 P47／真机阶段完成。
        return nil
    }
}

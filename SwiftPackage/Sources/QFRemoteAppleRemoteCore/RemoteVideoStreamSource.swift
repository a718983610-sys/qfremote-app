// 真实远程帧源（2026-12-13 父线接手豆包①）
// 信令通道收到的 Annex B 码流经 append 入队，RealFramePipeline 以
// VideoStreamSourceProtocol 同一入口消费。队列有界：积压超限丢最旧帧，
// 不阻塞信令接收；关键帧只认 IDR（NAL type 5），与 Replay 源同口径。

import Foundation

public final class RemoteVideoStreamSource: VideoStreamSourceProtocol {
    public let kind: VideoStreamKind = .remote
    private let lock = NSLock()
    private var queue: [VideoSample] = []
    private var sequence = 0
    private let capacity: Int
    public private(set) var droppedCount = 0

    public init(capacity: Int = 120) {
        self.capacity = max(1, capacity)
    }

    /// 信令/传输层投递一帧 Annex B 字节。空帧忽略。
    public func append(annexB bytes: Data, presentationTimestampSeconds: Double) {
        guard !bytes.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }
        sequence += 1
        let sample = VideoSample(sequenceNumber: sequence,
                                 isKeyFrame: Self.containsIDR(bytes),
                                 bytes: bytes,
                                 presentationTimestampSeconds: presentationTimestampSeconds)
        queue.append(sample)
        if queue.count > capacity {
            let overflow = queue.count - capacity
            queue.removeFirst(overflow)
            droppedCount += overflow
        }
    }

    public func nextSample() -> VideoSample? {
        lock.lock()
        defer { lock.unlock() }
        return queue.isEmpty ? nil : queue.removeFirst()
    }

    public var pendingCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return queue.count
    }

    /// Annex B 起始码扫描：任一 NAL type==5（IDR）即关键帧。
    static func containsIDR(_ data: Data) -> Bool {
        let bytes = [UInt8](data)
        guard bytes.count >= 4 else { return false }
        var i = 0
        while i + 3 < bytes.count {
            if bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 1 {
                if bytes[i + 3] & 0x1F == 5 { return true }
                i += 4
            } else if i + 4 < bytes.count && bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 0 && bytes[i + 3] == 1 {
                if bytes[i + 4] & 0x1F == 5 { return true }
                i += 5
            } else {
                i += 1
            }
        }
        return false
    }
}

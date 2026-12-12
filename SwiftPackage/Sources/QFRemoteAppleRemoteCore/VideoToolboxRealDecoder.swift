// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实 VideoToolbox 解码器：VTDecompressionSession 真实创建、SPS／PPS 解析、
// 解码输出回调。解码以同步模式驱动（decode 调用在回调触发后返回，
// 测试可确定性等待）；输出为真实 CVPixelBuffer。
// 与 VideoToolboxDecoderSkeleton 的区别：骨架只记账不解码；
// 本类真实调用 VideoToolbox，失败时走与骨架同一套计数／状态口径
// （连续失败上限 3 次、非关键帧失败置 stalled 并请求关键帧）。

import Foundation
import VideoToolbox
import CoreMedia

/// 真实 VideoToolbox 解码器。
public final class VideoToolboxRealDecoder {
    public private(set) var status: DecoderStatus = .idle
    public private(set) var decodedCount = 0
    public private(set) var failedCount = 0
    public private(set) var consecutiveFailures = 0
    public private(set) var keyFrameRequests = 0
    /// 解码成功回调：解码帧＋真实 CVPixelBuffer（回调期间有效，调用方须即时复制所需数据）。
    public var onFrame: ((DecodedFrame, CVPixelBuffer) -> Void)?
    /// 解码失败回调：机器可读原因（不冒充服务端错误码）。
    public var onFailure: ((String) -> Void)?

    private var session: VTDecompressionSession?
    private var formatDescription: CMFormatDescription?
    private let lock = NSLock()
    private var pending: [Int: (sequenceNumber: Int, isKeyFrame: Bool, presentationTimestampSeconds: Double)] = [:]
    private var nextToken = 1
    private var nextHandle: UInt64 = 1

    public init() {}

    deinit {
        invalidate()
    }

    /// 以格式描述配置解码会话（格式描述可从编码输出或 SPS／PPS 得到）。
    public func configure(formatDescription: CMFormatDescription) throws {
        invalidate()
        self.formatDescription = formatDescription
        var callbackRecord = VTDecompressionOutputCallbackRecord(
            decompressionOutputCallback: Self.outputCallback,
            decompressionOutputRefCon: Unmanaged.passUnretained(self).toOpaque())
        let imageBufferAttributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
        ]
        var newSession: VTDecompressionSession?
        let createStatus = VTDecompressionSessionCreate(
            allocator: nil,
            formatDescription: formatDescription,
            decoderSpecification: nil,
            imageBufferAttributes: imageBufferAttributes as CFDictionary,
            outputCallback: &callbackRecord,
            decompressionSessionOut: &newSession)
        guard createStatus == noErr, let newSession = newSession else {
            throw RemoteSessionError.decodeUnavailable
        }
        session = newSession
        status = .active
    }

    /// 以原始 SPS／PPS 字节配置解码会话（先建格式描述，再建会话）。
    public func configure(sps: Data, pps: Data) throws {
        // 空参数集无法建格式描述；非空 Data 的 baseAddress 恒不为 nil，下行解包安全。
        guard !sps.isEmpty, !pps.isEmpty else {
            throw RemoteSessionError.decodeUnavailable
        }
        var builtDescription: CMFormatDescription?
        let buildStatus = sps.withUnsafeBytes { spsRaw in
            pps.withUnsafeBytes { ppsRaw in
                var pointers: [UnsafePointer<UInt8>] = [
                    spsRaw.baseAddress!.assumingMemoryBound(to: UInt8.self),
                    ppsRaw.baseAddress!.assumingMemoryBound(to: UInt8.self),
                ]
                var sizes: [Int] = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: nil,
                    parameterSetCount: 2,
                    parameterSetPointers: &pointers,
                    parameterSetSizes: &sizes,
                    nalUnitHeaderLength: 4,
                    formatDescriptionOut: &builtDescription)
            }
        }
        guard buildStatus == noErr, let builtDescription = builtDescription else {
            throw RemoteSessionError.decodeUnavailable
        }
        try configure(formatDescription: builtDescription)
    }

    /// 解码一个 CMSampleBuffer（同步模式：回调触发后返回）。
    public func decode(sampleBuffer: CMSampleBuffer, sequenceNumber: Int, isKeyFrame: Bool, presentationTimestampSeconds: Double) {
        guard let session = session, status != .failed else {
            recordFailure("decoder not runnable: \(status.rawValue)", isKeyFrame: isKeyFrame)
            return
        }
        lock.lock()
        let token = nextToken
        nextToken += 1
        pending[token] = (sequenceNumber, isKeyFrame, presentationTimestampSeconds)
        lock.unlock()
        var infoFlags = VTDecodeInfoFlags()
        let decodeStatus = VTDecompressionSessionDecodeFrame(
            session,
            sampleBuffer: sampleBuffer,
            flags: [],
            frameRefcon: UnsafeMutableRawPointer(bitPattern: UInt(token)),
            infoFlagsOut: &infoFlags)
        if decodeStatus != noErr {
            lock.lock()
            pending.removeValue(forKey: token)
            lock.unlock()
            recordFailure("VTDecompressionSessionDecodeFrame failed: \(decodeStatus)", isKeyFrame: isKeyFrame)
        }
    }

    /// 解码一段 Annex B 码流（起始码分隔；内部转 AVCC 后组装 CMSampleBuffer）。
    public func decodeAnnexB(_ data: Data, presentationTimestampSeconds: Double, sequenceNumber: Int, isKeyFrame: Bool) {
        guard let formatDescription = formatDescription else {
            recordFailure("no format description configured", isKeyFrame: isKeyFrame)
            return
        }
        let nals = AnnexBParser.splitNALUnits(data)
        guard !nals.isEmpty else {
            recordFailure("no NAL units in input", isKeyFrame: isKeyFrame)
            return
        }
        let avcc = AnnexBParser.annexBToAVCC(nals: nals)
        guard let sampleBuffer = Self.makeSampleBuffer(avccData: avcc, formatDescription: formatDescription, presentationTimestampSeconds: presentationTimestampSeconds) else {
            recordFailure("cannot build sample buffer", isKeyFrame: isKeyFrame)
            return
        }
        decode(sampleBuffer: sampleBuffer, sequenceNumber: sequenceNumber, isKeyFrame: isKeyFrame, presentationTimestampSeconds: presentationTimestampSeconds)
    }

    /// 请求关键帧（与骨架同一口径：计数＋1，供调用方通知码流源）。
    public func requestKeyFrame() {
        keyFrameRequests += 1
    }

    /// 重置计数与状态，销毁解码会话。
    public func reset() {
        invalidate()
        status = .idle
        consecutiveFailures = 0
        keyFrameRequests = 0
        lock.lock()
        pending.removeAll()
        lock.unlock()
    }

    /// 销毁解码会话（不重置计数；reset() 会同时重置计数）。
    public func invalidate() {
        if let session = session {
            VTDecompressionSessionInvalidate(session)
        }
        session = nil
        formatDescription = nil
    }

    // MARK: - 输出回调

    private static let outputCallback: VTDecompressionOutputCallback = { refcon, sourceFrameRefCon, status, _, imageBuffer, presentationTimeStamp, _ in
        guard let refcon = refcon else { return }
        let decoder = Unmanaged<VideoToolboxRealDecoder>.fromOpaque(refcon).takeUnretainedValue()
        decoder.handleOutput(status: status, sourceFrameRefCon: sourceFrameRefCon, imageBuffer: imageBuffer, presentationTimeStamp: presentationTimeStamp)
    }

    private func handleOutput(status: OSStatus, sourceFrameRefCon: UnsafeMutableRawPointer?, imageBuffer: CVImageBuffer?, presentationTimeStamp: CMTime) {
        let token = sourceFrameRefCon.map { Int(bitPattern: $0) } ?? 0
        lock.lock()
        let info = pending.removeValue(forKey: token)
        lock.unlock()
        let isKeyFrame = info?.isKeyFrame ?? false
        guard status == noErr, let imageBuffer = imageBuffer, let pixelBuffer = imageBuffer as? CVPixelBuffer else {
            recordFailure("decode output failed: \(status)", isKeyFrame: isKeyFrame)
            return
        }
        consecutiveFailures = 0
        decodedCount += 1
        lock.lock()
        let handle = nextHandle
        nextHandle += 1
        lock.unlock()
        let frame = DecodedFrame(
            sequenceNumber: info?.sequenceNumber ?? -1,
            presentationTimestampSeconds: info?.presentationTimestampSeconds ?? CMTimeGetSeconds(presentationTimeStamp),
            isKeyFrame: isKeyFrame,
            pixelBufferHandle: handle)
        onFrame?(frame, pixelBuffer)
    }

    // MARK: - 失败记账（与骨架同一口径）

    private func recordFailure(_ reason: String, isKeyFrame: Bool) {
        failedCount += 1
        consecutiveFailures += 1
        if isKeyFrame || consecutiveFailures >= VideoToolboxDecoderSkeleton.maxConsecutiveFailures {
            status = .failed
        } else {
            if status == .active { status = .stalled }
            keyFrameRequests += 1
        }
        onFailure?(reason)
    }

    // MARK: - CMSampleBuffer 组装

    private static func makeSampleBuffer(avccData: Data, formatDescription: CMFormatDescription, presentationTimestampSeconds: Double) -> CMSampleBuffer? {
        guard !avccData.isEmpty else { return nil }
        var blockBuffer: CMBlockBuffer?
        var status = CMBlockBufferCreateWithMemoryBlock(
            allocator: nil,
            memoryBlock: nil,
            blockLength: avccData.count,
            blockAllocator: nil,
            customBlockSource: nil,
            offsetToData: 0,
            dataLength: avccData.count,
            flags: 0,
            blockBufferOut: &blockBuffer)
        guard status == noErr, let blockBuffer = blockBuffer else { return nil }
        status = avccData.withUnsafeBytes { ptr in
            guard let baseAddress = ptr.baseAddress else { return -1 }
            return CMBlockBufferReplaceDataBytes(with: baseAddress, blockBuffer: blockBuffer, offsetIntoDestination: 0, dataLength: avccData.count)
        }
        guard status == noErr else { return nil }
        var timing = CMSampleTimingInfo(
            duration: CMTime.invalid,
            presentationTimeStamp: CMTime(seconds: presentationTimestampSeconds, preferredTimescale: 600),
            decodeTimeStamp: CMTime.invalid)
        var sampleSize = avccData.count
        var sampleBuffer: CMSampleBuffer?
        status = CMSampleBufferCreateReady(
            allocator: nil,
            dataBuffer: blockBuffer,
            formatDescription: formatDescription,
            sampleCount: 1,
            sampleTimingEntryCount: 1,
            sampleTimingArray: &timing,
            sampleSizeEntryCount: 1,
            sampleSizeArray: &sampleSize,
            sampleBufferOut: &sampleBuffer)
        guard status == noErr else { return nil }
        return sampleBuffer
    }
}

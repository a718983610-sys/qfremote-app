// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实解码测试：VTCompressionSession 编码真实帧 → VideoToolboxRealDecoder
// 真实解码。全部在 macOS／iOS 真实 VideoToolbox 上执行，非合成记账。
// 说明：损坏码流的解码失败形态因解码器实现而异，不可逐字节断言；
// 本文件以空输入（可确定性失败）覆盖连续失败上限逻辑，损坏位流场景
// 留待真机手工验证（见 testRealDecode_EmptyInput_ConsecutiveLimit 注释）。

import XCTest
import CoreMedia
import VideoToolbox
import CoreVideo
@testable import QFRemoteAppleRemoteCore

final class RealVideoDecoderTests: XCTestCase {

    // MARK: - H.264 测试码流生成器（in-test 真实编码）

    final class H264TestEncoder {
        let width: Int
        let height: Int
        private var session: VTCompressionSession?
        private(set) var sampleBuffers: [CMSampleBuffer] = []
        private(set) var formatDescription: CMFormatDescription?
        private let lock = NSLock()

        init(width: Int = 64, height: Int = 48) throws {
            self.width = width
            self.height = height
            var callbackRecord = VTCompressionOutputCallbackRecord(
                outputCallback: Self.outputCallback,
                outputCallbackRefCon: Unmanaged.passUnretained(self).toOpaque())
            var sessionOut: VTCompressionSession?
            let createStatus = VTCompressionSessionCreate(
                allocator: nil,
                width: Int32(width),
                height: Int32(height),
                codecType: kCMVideoCodecType_H264,
                encoderSpecification: nil,
                imageBufferAttributes: [
                    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                    kCVPixelBufferWidthKey as String: width,
                    kCVPixelBufferHeightKey as String: height,
                ] as CFDictionary,
                compressedDataAllocator: nil,
                outputCallback: &callbackRecord,
                refcon: Unmanaged.passUnretained(self).toOpaque(),
                compressionSessionOut: &sessionOut)
            guard createStatus == noErr, let sessionOut = sessionOut else {
                throw RemoteSessionError.decodeUnavailable
            }
            session = sessionOut
            guard VTSessionSetProperty(sessionOut, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanFalse) == noErr,
                  VTSessionSetProperty(sessionOut, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: 10)) == noErr,
                  VTSessionSetProperty(sessionOut, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse) == noErr,
                  VTSessionSetProperty(sessionOut, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Baseline_AutoLevel) == noErr,
                  VTSessionSetProperty(sessionOut, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: 200_000)) == noErr,
                  VTCompressionSessionPrepareToEncodeFrames(sessionOut) == noErr else {
                throw RemoteSessionError.decodeUnavailable
            }
        }

        deinit {
            if let session = session {
                VTCompressionSessionInvalidate(session)
            }
        }

        private static let outputCallback: VTCompressionOutputCallback = { refcon, _, _, _, _, sampleBuffer in
            guard let refcon = refcon, let sampleBuffer = sampleBuffer else { return }
            let encoder = Unmanaged<H264TestEncoder>.fromOpaque(refcon).takeUnretainedValue()
            encoder.lock.lock()
            encoder.sampleBuffers.append(sampleBuffer)
            if encoder.formatDescription == nil {
                encoder.formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer)
            }
            encoder.lock.unlock()
        }

        /// 编码 frames 帧；第 0 帧为纯红（像素内容断言用），其余帧颜色随序号变化。
        func encode(frames: Int, keyFrameInterval: Int = 10) throws {
            guard let session = session else { throw RemoteSessionError.decodeUnavailable }
            for index in 0..<frames {
                var pixelBuffer: CVPixelBuffer?
                let attrs = [
                    kCVPixelBufferCGImageCompatibilityKey as String: kCFBooleanTrue,
                    kCVPixelBufferCGBitmapContextCompatibilityKey as String: kCFBooleanTrue,
                ] as CFDictionary
                guard CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs, &pixelBuffer) == kCVReturnSuccess,
                      let pixelBuffer = pixelBuffer else {
                    throw RemoteSessionError.decodeUnavailable
                }
                CVPixelBufferLockBaseAddress(pixelBuffer, [])
                let base = CVPixelBufferGetBaseAddress(pixelBuffer)!
                let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
                let color = fillColor(index: index)
                for y in 0..<height {
                    let row = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
                    for x in 0..<width {
                        row[x * 4 + 0] = color.b
                        row[x * 4 + 1] = color.g
                        row[x * 4 + 2] = color.r
                        row[x * 4 + 3] = 255
                    }
                }
                CVPixelBufferUnlockBaseAddress(pixelBuffer, [])
                var frameProperties: [String: Any]? = nil
                if index % keyFrameInterval == 0 {
                    frameProperties = [kVTEncodeFrameOptionKey_ForceKeyFrame as String: kCFBooleanTrue]
                }
                let pts = CMTime(value: CMTimeValue(index), timescale: 60)
                let encodeStatus = VTCompressionSessionEncodeFrame(
                    session,
                    imageBuffer: pixelBuffer,
                    presentationTimeStamp: pts,
                    duration: CMTime.invalid,
                    frameProperties: frameProperties as CFDictionary?,
                    sourceFrameRefcon: nil,
                    infoFlagsOut: nil)
                guard encodeStatus == noErr else { throw RemoteSessionError.decodeUnavailable }
            }
            guard VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid) == noErr else {
                throw RemoteSessionError.decodeUnavailable
            }
        }

        /// 填充色：第 0 帧纯红；其余帧随序号变化（保证帧间不同）。
        func fillColor(index: Int) -> (r: UInt8, g: UInt8, b: UInt8) {
            if index == 0 { return (255, 0, 0) }
            return (UInt8((index * 20) % 256), 80, 30)
        }

        /// 从格式描述取 SPS／PPS（原始 NAL 字节，不含起始码）。
        func parameterSets() -> (sps: Data, pps: Data)? {
            guard let formatDescription = formatDescription else { return nil }
            var count = 0
            var spsPtr: UnsafePointer<UInt8>?
            var spsSize = 0
            var ppsPtr: UnsafePointer<UInt8>?
            var ppsSize = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(formatDescription, parameterSetIndex: 0, parameterSetPointerOut: &spsPtr, parameterSetSizeOut: &spsSize, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil) == noErr,
                  CMVideoFormatDescriptionGetH264ParameterSetAtIndex(formatDescription, parameterSetIndex: 1, parameterSetPointerOut: &ppsPtr, parameterSetSizeOut: &ppsSize, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                  let spsPtr = spsPtr, let ppsPtr = ppsPtr else { return nil }
            return (Data(bytes: spsPtr, count: spsSize), Data(bytes: ppsPtr, count: ppsSize))
        }

        /// 全部编码输出拼成 Annex B 码流。
        func annexBData() -> Data? {
            var out = Data()
            for sampleBuffer in sampleBuffers {
                guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return nil }
                var totalLength = 0
                var dataPointer: UnsafeMutablePointer<Int8>?
                guard CMBlockBufferGetDataPointer(blockBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLength, dataPointerOut: &dataPointer) == kCMBlockBufferNoErr,
                      let dataPointer = dataPointer else { return nil }
                let avcc = Data(bytes: dataPointer, count: totalLength)
                var offset = 0
                while offset + 4 <= avcc.count {
                    let b0 = Int(avcc[offset]), b1 = Int(avcc[offset + 1])
                    let b2 = Int(avcc[offset + 2]), b3 = Int(avcc[offset + 3])
                    let length = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
                    let nalStart = offset + 4
                    let nalEnd = nalStart + length
                    guard length > 0, nalEnd <= avcc.count else { return nil }
                    out.append(contentsOf: [0, 0, 0, 1])
                    out.append(avcc[nalStart..<nalEnd])
                    offset = nalEnd
                }
            }
            return out
        }
    }

    // MARK: - 像素读回

    static func averageBGRA(of pixelBuffer: CVPixelBuffer) -> (b: Double, g: Double, r: Double) {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        let base = CVPixelBufferGetBaseAddress(pixelBuffer)!
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        var bSum = 0, gSum = 0, rSum = 0
        for y in 0..<height {
            let row = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
            for x in 0..<width {
                bSum += Int(row[x * 4])
                gSum += Int(row[x * 4 + 1])
                rSum += Int(row[x * 4 + 2])
            }
        }
        let n = Double(width * height)
        return (Double(bSum) / n, Double(gSum) / n, Double(rSum) / n)
    }

    // MARK: - 测试

    func testRealDecode_RoundTrip_ProducesPixelBuffers() throws {
        let encoder = try H264TestEncoder(width: 64, height: 48)
        try encoder.encode(frames: 12, keyFrameInterval: 10)
        XCTAssertEqual(encoder.sampleBuffers.count, 12, "encoder must emit one sample buffer per frame")
        guard let formatDescription = encoder.formatDescription else {
            XCTFail("encoder produced no format description")
            return
        }
        let decoder = VideoToolboxRealDecoder()
        try decoder.configure(formatDescription: formatDescription)
        var received: [(frame: DecodedFrame, buffer: CVPixelBuffer)] = []
        decoder.onFrame = { frame, buffer in received.append((frame, buffer)) }
        for (index, sampleBuffer) in encoder.sampleBuffers.enumerated() {
            decoder.decode(
                sampleBuffer: sampleBuffer,
                sequenceNumber: index,
                isKeyFrame: index % 10 == 0,
                presentationTimestampSeconds: Double(index) / 60.0)
        }
        XCTAssertEqual(decoder.decodedCount, 12)
        XCTAssertEqual(received.count, 12)
        XCTAssertEqual(decoder.failedCount, 0)
        XCTAssertEqual(decoder.status, .active)
        XCTAssertEqual(CVPixelBufferGetWidth(received[0].buffer), 64)
        XCTAssertEqual(CVPixelBufferGetHeight(received[0].buffer), 48)
        XCTAssertEqual(received.map { $0.frame.sequenceNumber }, Array(0..<12))
    }

    func testRealDecode_AnnexB_SPSPPS_BuildsFormatDescription() throws {
        let encoder = try H264TestEncoder(width: 64, height: 48)
        try encoder.encode(frames: 12, keyFrameInterval: 10)
        guard let (sps, pps) = encoder.parameterSets() else {
            XCTFail("encoder produced no SPS/PPS")
            return
        }
        XCTAssertFalse(sps.isEmpty)
        XCTAssertFalse(pps.isEmpty)
        let decoder = VideoToolboxRealDecoder()
        try decoder.configure(sps: sps, pps: pps)
        var receivedCount = 0
        decoder.onFrame = { _, _ in receivedCount += 1 }
        guard let annexB = encoder.annexBData() else {
            XCTFail("encoder produced no Annex B data")
            return
        }
        let units = AnnexBParser.accessUnits(annexB)
        XCTAssertEqual(units.count, 12, "one access unit per encoded frame")
        for (index, unit) in units.enumerated() {
            let bytes = AnnexBParser.joinAnnexB(nals: unit)
            let isKey = unit.contains { AnnexBParser.nalUnitType($0) == 5 }
            decoder.decodeAnnexB(
                bytes,
                presentationTimestampSeconds: Double(index) / 60.0,
                sequenceNumber: index,
                isKeyFrame: isKey)
        }
        XCTAssertEqual(decoder.decodedCount, 12)
        XCTAssertEqual(receivedCount, 12)
        XCTAssertEqual(decoder.failedCount, 0)
    }

    func testRealDecode_PixelContentMatches() throws {
        let encoder = try H264TestEncoder(width: 64, height: 48)
        try encoder.encode(frames: 1, keyFrameInterval: 10)
        XCTAssertEqual(encoder.sampleBuffers.count, 1)
        guard let formatDescription = encoder.formatDescription else {
            XCTFail("encoder produced no format description")
            return
        }
        let decoder = VideoToolboxRealDecoder()
        try decoder.configure(formatDescription: formatDescription)
        var decodedBuffer: CVPixelBuffer?
        decoder.onFrame = { _, buffer in decodedBuffer = buffer }
        decoder.decode(
            sampleBuffer: encoder.sampleBuffers[0],
            sequenceNumber: 0,
            isKeyFrame: true,
            presentationTimestampSeconds: 0)
        guard let decodedBuffer = decodedBuffer else {
            XCTFail("no frame decoded")
            return
        }
        // 第 0 帧为纯红；YUV 有损压缩下红通道仍须显著高于蓝／绿。
        let average = Self.averageBGRA(of: decodedBuffer)
        XCTAssertGreaterThan(average.r, 150, "red channel mean \(average.r)")
        XCTAssertLessThan(average.g, 100, "green channel mean \(average.g)")
        XCTAssertLessThan(average.b, 100, "blue channel mean \(average.b)")
    }

    func testRealDecode_EmptyInput_ConsecutiveLimit() throws {
        let encoder = try H264TestEncoder(width: 64, height: 48)
        try encoder.encode(frames: 2, keyFrameInterval: 10)
        guard let formatDescription = encoder.formatDescription else {
            XCTFail("encoder produced no format description")
            return
        }
        let decoder = VideoToolboxRealDecoder()
        try decoder.configure(formatDescription: formatDescription)
        var failures: [String] = []
        decoder.onFailure = { failures.append($0) }
        // 空输入可确定性失败（无 NAL 单元，组装不出样例缓冲）。
        // 损坏位流的失败形态因解码器实现而异，不可逐字节断言，留待真机手工验证。
        for i in 0..<3 {
            decoder.decodeAnnexB(Data(), presentationTimestampSeconds: Double(i) / 60.0, sequenceNumber: 100 + i, isKeyFrame: false)
        }
        XCTAssertEqual(decoder.failedCount, 3)
        XCTAssertEqual(decoder.consecutiveFailures, 3)
        XCTAssertEqual(decoder.status, .failed)
        XCTAssertEqual(failures.count, 3)
    }

    func testRealDecode_InvalidParameterSets_Throws() {
        let decoder = VideoToolboxRealDecoder()
        XCTAssertThrowsError(try decoder.configure(sps: Data([0x67, 0x42, 0x00]), pps: Data([0x68, 0x00])))
    }

    func testReplayFile_ReadDecodeChain() throws {
        let encoder = try H264TestEncoder(width: 64, height: 48)
        try encoder.encode(frames: 30, keyFrameInterval: 10)
        guard let annexB = encoder.annexBData() else {
            XCTFail("encoder produced no Annex B data")
            return
        }
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("p47-replay-\(UUID().uuidString).h264")
        try annexB.write(to: tempURL)
        defer { try? FileManager.default.removeItem(at: tempURL) }
        let probe = try ReplayVideoStreamSource(fileURL: tempURL, frameRate: 60)
        var readCount = 0
        var keyFrames = 0
        while let sample = probe.nextSample() {
            readCount += 1
            if sample.isKeyFrame { keyFrames += 1 }
        }
        XCTAssertEqual(readCount, 30, "one sample per encoded frame")
        XCTAssertEqual(keyFrames, 3, "keyframes at 0, 10, 20")
        guard let (sps, pps) = encoder.parameterSets() else {
            XCTFail("encoder produced no SPS/PPS")
            return
        }
        let decoder = VideoToolboxRealDecoder()
        try decoder.configure(sps: sps, pps: pps)
        let source = try ReplayVideoStreamSource(fileURL: tempURL, frameRate: 60)
        var pipeline = RealFramePipeline(
            source: source,
            decoder: decoder,
            renderer: MetalRendererSkeleton())
        let counts = pipeline.drain(displaySize: CGSize(width: 64, height: 48))
        XCTAssertEqual(counts.fed, 30)
        XCTAssertEqual(counts.decoded, 30)
        XCTAssertEqual(counts.presented, 30)
        XCTAssertEqual(counts.dropped, 0)
        XCTAssertEqual(counts.failed, 0)
    }
}

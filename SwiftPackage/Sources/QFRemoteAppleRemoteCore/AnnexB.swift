// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// Annex B（起始码分隔）H.264 码流字节级解析：起始码剥离、NAL 单元切分、
// 接入单元分组、Annex B ↔ AVCC 互转。只做字节级解析，不做熵解码；
// SPS／PPS 原样交给 VideoToolbox（仿真预防字节由其处理）。
//
// D02 修复（2026-12-11，QFR-300-P47-IMPLEMENTATION-AUTH-20261211-001／Q2）：
// 旧 accessUnits() 把每个后续 slice 切成新接入单元，且 SPS 单独触发
// 分割、SPS 当关键帧，导致每帧两 slice 的码流被数成两倍（24 vs 12、
// 60 vs 30、关键帧 6 vs 3）。新算法按 slice 头图像身份字段
// （first_mb_in_slice、frame_num、pic_order_cnt、IDR 状态）判定真实
// 图像边界；SPS／PPS／AUD／SEI 不单独成 AU；仅含参数集的尾部单元丢弃。
// 参数集未知时退化为仅按 first_mb_in_slice 分组并记诊断。
// 旧算法保留为 legacyAccessUnitsForDiagnostics 供新旧对照。

import Foundation

/// Annex B 解析器（纯函数、无状态）。
public enum AnnexBParser {
    /// NAL 单元类型（H.264 first byte & 0x1F）。
    public static func nalUnitType(_ nal: Data) -> UInt8 {
        guard let first = nal.first else { return 0 }
        return first & 0x1F
    }

    /// 按起始码切分 NAL 单元（起始码本身剥离；空段丢弃）。
    public static func splitNALUnits(_ data: Data) -> [Data] {
        let bytes = [UInt8](data)
        var starts: [(index: Int, length: Int)] = []
        var i = 0
        while i + 2 < bytes.count {
            if bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 1 {
                starts.append((i, 3))
                i += 3
            } else if i + 3 < bytes.count && bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 0 && bytes[i + 3] == 1 {
                starts.append((i, 4))
                i += 4
            } else {
                i += 1
            }
        }
        var units: [Data] = []
        for (idx, start) in starts.enumerated() {
            let payloadStart = start.index + start.length
            let payloadEnd = (idx + 1 < starts.count) ? starts[idx + 1].index : bytes.count
            if payloadEnd > payloadStart {
                units.append(Data(bytes[payloadStart..<payloadEnd]))
            }
        }
        return units
    }

    // MARK: - D02：H.264 slice 头解析（图像身份判定用）

    /// SPS 解析出的定长字段（仅取 slice 头解析所需的几项）。
    public struct H264SPSInfo: Equatable {
        /// log2_max_frame_num_minus4（frame_num 占 log2MaxFrameNumMinus4 + 4 位）。
        public let log2MaxFrameNumMinus4: Int
        /// pic_order_cnt_type（0 时 slice 头含 pic_order_cnt_lsb）。
        public let picOrderCntType: Int
        /// log2_max_pic_order_cnt_lsb_minus4（仅 pic_order_cnt_type == 0 时有意义）。
        public let log2MaxPicOrderCntLsbMinus4: Int?

        public init(log2MaxFrameNumMinus4: Int, picOrderCntType: Int, log2MaxPicOrderCntLsbMinus4: Int?) {
            self.log2MaxFrameNumMinus4 = log2MaxFrameNumMinus4
            self.picOrderCntType = picOrderCntType
            self.log2MaxPicOrderCntLsbMinus4 = log2MaxPicOrderCntLsbMinus4
        }
    }

    /// 一个 VCL slice 所属图像的身份。
    public struct SlicePictureIdentity: Equatable {
        /// 是否 IDR slice（NAL type 5）。
        public let isIDR: Bool
        /// 非 IDR slice 的 frame_num；IDR slice 为 nil。
        public let frameNum: Int?
        /// IDR slice 的 idr_pic_id；非 IDR slice 为 nil。
        public let idrPicId: Int?
        /// pic_order_cnt_lsb（仅 pic_order_cnt_type == 0 的非 IDR slice 有值）。
        public let picOrderCntLsb: Int?
        /// first_mb_in_slice。
        public let firstMBInSlice: Int

        public init(isIDR: Bool, frameNum: Int?, idrPicId: Int?, picOrderCntLsb: Int?, firstMBInSlice: Int) {
            self.isIDR = isIDR
            self.frameNum = frameNum
            self.idrPicId = idrPicId
            self.picOrderCntLsb = picOrderCntLsb
            self.firstMBInSlice = firstMBInSlice
        }
    }

    /// 逐位读取器（RBSP 字节上按 H.264 语法读 u(n)／ue(v)／se(v)）。
    /// 越界读取不 crash：置 overflowed 标志，调用方据此丢弃本次解析结果。
    private struct BitReader {
        private let bytes: [UInt8]
        private var bitPos: Int = 0
        private(set) var overflowed: Bool = false

        init(_ bytes: [UInt8]) { self.bytes = bytes }

        var remainingBits: Int { max(0, bytes.count * 8 - bitPos) }

        mutating func u(_ count: Int) -> Int {
            guard count > 0 else { return 0 }
            guard remainingBits >= count else { overflowed = true; return 0 }
            var value = 0
            for _ in 0..<count {
                let byte = bytes[bitPos / 8]
                let bit = (byte >> (7 - bitPos % 8)) & 1
                value = (value << 1) | Int(bit)
                bitPos += 1
            }
            return value
        }

        mutating func ue() -> Int {
            var leadingZeros = 0
            while true {
                let bit = u(1)
                if overflowed { return 0 }
                if bit == 1 { break }
                leadingZeros += 1
                if leadingZeros > 31 { overflowed = true; return 0 }
            }
            if leadingZeros == 0 { return 0 }
            let suffix = u(leadingZeros)
            if overflowed { return 0 }
            return (1 << leadingZeros) - 1 + suffix
        }

        mutating func se() -> Int {
            let value = ue()
            if overflowed { return 0 }
            return (value % 2 == 1) ? (value + 1) / 2 : -(value / 2)
        }
    }

    /// 去仿真预防字节（00 00 03 → 00 00），供 slice 头／参数集位解析用。
    private static func removeEmulationPrevention(_ nal: Data) -> [UInt8] {
        let bytes = [UInt8](nal)
        var out: [UInt8] = []
        out.reserveCapacity(bytes.count)
        var i = 0
        while i < bytes.count {
            if i + 2 < bytes.count && bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 3 {
                out.append(0)
                out.append(0)
                i += 3
            } else {
                out.append(bytes[i])
                i += 1
            }
        }
        return out
    }

    /// 解析 SPS NAL（不含 NAL 头字节）。返回 (seq_parameter_set_id, 信息)。
    /// 只读到 pic_order_cnt_type 一项为止；其后字段与本解析无关。
    public static func parseSPS(_ nal: Data) -> (spsID: Int, info: H264SPSInfo)? {
        guard nal.count >= 2, nalUnitType(nal) == 7 else { return nil }
        var reader = BitReader(removeEmulationPrevention(nal.dropFirst()))
        let profileIdc = reader.u(8)
        _ = reader.u(8) // constraint_set flags + reserved
        _ = reader.u(8) // level_idc
        let spsID = reader.ue()
        if reader.overflowed { return nil }
        // 高 profile 含 chroma_format_idc 等附加字段。
        if [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].contains(profileIdc) {
            let chromaFormatIdc = reader.ue()
            if reader.overflowed { return nil }
            if chromaFormatIdc == 3 { _ = reader.u(1) }
            _ = reader.ue() // bit_depth_luma_minus8
            _ = reader.ue() // bit_depth_chroma_minus8
            _ = reader.u(1) // qpprime_y_zero_transform_bypass_flag
            if reader.u(1) == 1 { // seq_scaling_matrix_present_flag
                let count = (chromaFormatIdc != 3) ? 8 : 12
                for _ in 0..<count {
                    if reader.u(1) == 1 { // seq_scaling_list_present_flag
                        if !skipScalingList(&reader, size: 16) { return nil }
                    }
                }
            }
            if reader.overflowed { return nil }
        }
        let log2MaxFrameNumMinus4 = reader.ue()
        let picOrderCntType = reader.ue()
        if reader.overflowed { return nil }
        var log2MaxPicOrderCntLsbMinus4: Int? = nil
        if picOrderCntType == 0 {
            log2MaxPicOrderCntLsbMinus4 = reader.ue()
            if reader.overflowed { return nil }
        }
        return (spsID, H264SPSInfo(
            log2MaxFrameNumMinus4: log2MaxFrameNumMinus4,
            picOrderCntType: picOrderCntType,
            log2MaxPicOrderCntLsbMinus4: log2MaxPicOrderCntLsbMinus4))
    }

    /// 跳过一个 scaling list（H.264 语法：按 delta_scale 递推 nextScale）。
    private static func skipScalingList(_ reader: inout BitReader, size: Int) -> Bool {
        var lastScale = 8
        var nextScale = 8
        for _ in 0..<size {
            if nextScale != 0 {
                let deltaScale = reader.se()
                if reader.overflowed { return false }
                nextScale = (lastScale + deltaScale + 256) % 256
            }
            lastScale = (nextScale == 0) ? lastScale : nextScale
        }
        return true
    }

    /// 解析 PPS NAL（不含 NAL 头字节）。返回 (pic_parameter_set_id, seq_parameter_set_id)。
    public static func parsePPS(_ nal: Data) -> (ppsID: Int, spsID: Int)? {
        guard nal.count >= 2, nalUnitType(nal) == 8 else { return nil }
        var reader = BitReader(removeEmulationPrevention(nal.dropFirst()))
        let ppsID = reader.ue()
        let spsID = reader.ue()
        if reader.overflowed { return nil }
        return (ppsID, spsID)
    }

    /// 解析一个 VCL slice 的图像身份。
    /// - spsInfo 为 nil 时只读 first_mb_in_slice（其余身份字段为 nil），供无参数集退化分组用。
    /// - 任一字段越界／截断返回 nil（调用方退化分组并记诊断）。
    public static func slicePictureIdentity(_ nal: Data, spsInfo: H264SPSInfo?) -> SlicePictureIdentity? {
        let type = nalUnitType(nal)
        guard type == 1 || type == 5, nal.count >= 2 else { return nil }
        var reader = BitReader(removeEmulationPrevention(nal.dropFirst()))
        let firstMB = reader.ue()
        _ = reader.ue() // slice_type
        _ = reader.ue() // pic_parameter_set_id
        if reader.overflowed { return nil }
        if type == 5 {
            let idrPicId = reader.ue()
            if reader.overflowed { return nil }
            return SlicePictureIdentity(isIDR: true, frameNum: nil, idrPicId: idrPicId, picOrderCntLsb: nil, firstMBInSlice: firstMB)
        }
        guard let sps = spsInfo else {
            return SlicePictureIdentity(isIDR: false, frameNum: nil, idrPicId: nil, picOrderCntLsb: nil, firstMBInSlice: firstMB)
        }
        let frameNum = reader.u(sps.log2MaxFrameNumMinus4 + 4)
        var pocLsb: Int? = nil
        if sps.picOrderCntType == 0 {
            guard let bits = sps.log2MaxPicOrderCntLsbMinus4 else { return nil }
            pocLsb = reader.u(bits + 4)
        }
        if reader.overflowed { return nil }
        return SlicePictureIdentity(isIDR: false, frameNum: frameNum, idrPicId: nil, picOrderCntLsb: pocLsb, firstMBInSlice: firstMB)
    }

    /// 仅读 slice 头的 pic_parameter_set_id（供 PPS→SPS 查表用；读不出返回 nil）。
    private static func slicePPSID(_ nal: Data) -> Int? {
        guard nal.count >= 2 else { return nil }
        var reader = BitReader(removeEmulationPrevention(nal.dropFirst()))
        _ = reader.ue() // first_mb_in_slice
        _ = reader.ue() // slice_type
        let ppsID = reader.ue()
        if reader.overflowed { return nil }
        return ppsID
    }

    // MARK: - D02：按真实图像边界分组接入单元

    /// 按接入单元分组（D02 新算法）并附诊断记录。
    /// 分组规则：
    /// 1. VCL slice 按图像身份（IDR 状态／frame_num／idr_pic_id／pic_order_cnt_lsb）分组；
    ///    身份相同且非 wrap 冲突的连续 slice 属同一图像。
    /// 2. SPS／PPS／AUD／SEI 等非 VCL 不单独成 AU：SPS／PPS／AUD 前若当前单元已有 VCL
    ///    则先闭合当前单元、使参数集挂到下一图像；SEI 直接挂到当前单元。
    /// 3. 仅含参数集的尾部单元丢弃并记诊断。
    /// 4. 参数集未知（流内无可用 SPS）时退化为仅按 first_mb_in_slice 分组并记诊断；
    ///    单个 slice 头解析失败时该 slice 按 first_mb_in_slice 分组并记诊断。
    public static func accessUnitsWithDiagnostics(_ data: Data) -> (units: [[Data]], diagnostics: [String]) {
        let nals = splitNALUnits(data)
        var diagnostics: [String] = []

        // 先扫一遍参数集：SPS 按 id 建表，PPS 映射到 SPS。
        var spsByID: [Int: H264SPSInfo] = [:]
        var ppsToSPS: [Int: Int] = [:]
        for nal in nals {
            switch nalUnitType(nal) {
            case 7:
                if let (id, info) = parseSPS(nal) { spsByID[id] = info }
            case 8:
                if let (ppsID, spsID) = parsePPS(nal) { ppsToSPS[ppsID] = spsID }
            default:
                break
            }
        }
        let spsKnown = !spsByID.isEmpty
        if !spsKnown {
            diagnostics.append("D02-FALLBACK: no usable SPS in stream; grouping slices by first_mb_in_slice only")
        }

        var units: [[Data]] = []
        var current: [Data] = []
        var currentIdentity: SlicePictureIdentity? = nil
        var currentHasVCL = false
        var currentHasFirstMBZeroSlice = false
        var fallbackNoted = false

        func flush() {
            if !current.isEmpty {
                units.append(current)
                current = []
                currentIdentity = nil
                currentHasVCL = false
                currentHasFirstMBZeroSlice = false
            }
        }

        for (index, nal) in nals.enumerated() {
            let type = nalUnitType(nal)
            if type == 1 || type == 5 {
                // VCL slice：解析图像身份（查 PPS→SPS 表取对应 SPS）。
                var identity: SlicePictureIdentity? = nil
                if spsKnown, let ppsID = slicePPSID(nal), let spsID = ppsToSPS[ppsID], let sps = spsByID[spsID] {
                    identity = slicePictureIdentity(nal, spsInfo: sps)
                } else if spsKnown, spsByID.count == 1, let sps = spsByID.values.first {
                    // 单 SPS 流：不依赖 PPS 查表也能取到 SPS。
                    identity = slicePictureIdentity(nal, spsInfo: sps)
                }
                if identity == nil {
                    // 退化：只按 first_mb_in_slice 分组。
                    identity = slicePictureIdentity(nal, spsInfo: nil)
                    if !fallbackNoted {
                        diagnostics.append("D02-FALLBACK: slice header at NAL index \(index) could not be resolved to an SPS; grouping by first_mb_in_slice only")
                        fallbackNoted = true
                    }
                }
                guard let identity = identity else {
                    // 连 first_mb_in_slice 都读不出：该 slice 独立成单元，避免静默丢数据。
                    diagnostics.append("D02-UNPARSEABLE: slice at NAL index \(index) has unreadable header; emitted as its own unit")
                    flush()
                    units.append([nal])
                    continue
                }
                var startsNewPicture = false
                if let currentId = currentIdentity {
                    if identity.isIDR != currentId.isIDR
                        || identity.frameNum != currentId.frameNum
                        || identity.idrPicId != currentId.idrPicId
                        || identity.picOrderCntLsb != currentId.picOrderCntLsb {
                        startsNewPicture = true
                    } else if identity.firstMBInSlice == 0 && currentHasFirstMBZeroSlice {
                        // 帧号回绕碰撞的防护：同一身份下再次出现 first_mb 0 的 slice，
                        // 视为新图像开始（合法单图像内 second slice 的 first_mb 恒 > 0）。
                        startsNewPicture = true
                    }
                }
                if startsNewPicture { flush() }
                current.append(nal)
                currentIdentity = identity
                currentHasVCL = true
                if identity.firstMBInSlice == 0 { currentHasFirstMBZeroSlice = true }
            } else {
                // 非 VCL：SPS／PPS／AUD 出现且当前单元已有 VCL 时，先闭合当前单元，
                // 使参数集挂到下一图像；SEI 及其他直接挂到当前单元。
                if (type == 7 || type == 8 || type == 9) && currentHasVCL {
                    flush()
                }
                current.append(nal)
            }
        }
        if !current.isEmpty {
            if currentHasVCL {
                units.append(current)
            } else {
                diagnostics.append("D02-DISCARD: trailing parameter-set-only unit dropped (\(current.count) NALs, types \(current.map { nalUnitType($0) }))")
            }
        }
        return (units, diagnostics)
    }

    /// 按接入单元分组（D02 新算法）。诊断版见 accessUnitsWithDiagnostics。
    public static func accessUnits(_ data: Data) -> [[Data]] {
        accessUnitsWithDiagnostics(data).units
    }

    /// 旧算法（D02 修复前）保留作新旧对照诊断用。
    /// 缺陷：每个后续 slice 切成新接入单元；SPS 单独触发分割。
    public static func legacyAccessUnitsForDiagnostics(_ data: Data) -> [[Data]] {
        let nals = splitNALUnits(data)
        var units: [[Data]] = []
        var current: [Data] = []
        var currentHasSlice = false
        for nal in nals {
            let type = nalUnitType(nal)
            let isSlice = (type == 1 || type == 5)
            if isSlice && currentHasSlice {
                units.append(current)
                current = []
                currentHasSlice = false
            } else if type == 7 && !current.isEmpty {
                units.append(current)
                current = []
                currentHasSlice = false
            }
            current.append(nal)
            if isSlice { currentHasSlice = true }
        }
        if !current.isEmpty { units.append(current) }
        return units
    }

    /// NAL 单元组拼回 Annex B（每单元前加 4 字节起始码）。
    public static func joinAnnexB(nals: [Data]) -> Data {
        var out = Data()
        for nal in nals {
            out.append(contentsOf: [0, 0, 0, 1])
            out.append(nal)
        }
        return out
    }

    /// Annex B NAL 组转 AVCC（4 字节大端长度前缀），供 CMSampleBuffer 组装。
    public static func annexBToAVCC(nals: [Data]) -> Data {
        var out = Data()
        for nal in nals {
            var length = UInt32(nal.count).bigEndian
            out.append(Data(bytes: &length, count: 4))
            out.append(nal)
        }
        return out
    }
}

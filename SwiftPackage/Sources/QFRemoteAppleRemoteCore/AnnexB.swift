// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// Annex B（起始码分隔）H.264 码流字节级解析：起始码剥离、NAL 单元切分、
// 接入单元分组、Annex B ↔ AVCC 互转。只做字节级解析，不做熵解码；
// SPS／PPS 原样交给 VideoToolbox（仿真预防字节由其处理）。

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

    /// 按接入单元分组：新单元始于 SPS(7) 或“已有 slice 后又出现 slice”。
    /// 编码器每帧一个接入单元（关键帧含 SPS／PPS＋IDR，其余为单 slice）。
    public static func accessUnits(_ data: Data) -> [[Data]] {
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

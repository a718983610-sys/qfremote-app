// P47 D02 回归测试：接入单元按真实图像边界分组（AU-01～AU-07）。
// QFR-300-P47-IMPLEMENTATION-AUTH-20261211-001／Q2
// AU-08 由既有两条原合同测试（AnnexB 12、回放 30／3）在 CI 验收，不另立测试。
// 本文件只用 Foundation＋XCTest，不依赖 VideoToolbox，可在 Linux Swift 下复跑。

import XCTest
@testable import QFRemoteAppleRemoteCore

final class AnnexBAccessUnitTests: XCTestCase {

    // MARK: - 测试用位写器（构造最小合法 H.264 slice 头／SPS）

    struct BitWriter {
        var bytes: [UInt8] = []
        private var current: UInt8 = 0
        private var filled: Int = 0

        mutating func u(_ value: Int, _ count: Int) {
            for i in stride(from: count - 1, through: 0, by: -1) {
                current = (current << 1) | UInt8((value >> i) & 1)
                filled += 1
                if filled == 8 { bytes.append(current); current = 0; filled = 0 }
            }
        }

        mutating func ue(_ value: Int) {
            let codeNum = value + 1
            var leadingZeros = 0
            var n = codeNum
            while n > 1 { n >>= 1; leadingZeros += 1 }
            u(0, leadingZeros)
            u(codeNum, leadingZeros + 1)
        }

        /// 写 rbsp_stop_one_bit 并字节对齐。
        mutating func finish() -> Data {
            u(1, 1)
            if filled > 0 {
                current <<= (8 - filled)
                bytes.append(current)
                current = 0
                filled = 0
            }
            return Data(bytes)
        }
    }

    /// 最小 SPS：Baseline（profile 66）、log2_max_frame_num_minus4 = 0（frame_num 占 4 位）、
    /// pic_order_cnt_type = 2（slice 头无 pic_order_cnt_lsb）。
    static func makeSPS() -> Data {
        var writer = BitWriter()
        writer.u(66, 8) // profile_idc
        writer.u(0, 8)  // constraint flags
        writer.u(51, 8) // level_idc
        writer.ue(0)    // seq_parameter_set_id
        writer.ue(0)    // log2_max_frame_num_minus4
        writer.ue(2)    // pic_order_cnt_type
        var payload = Data([0x67])
        payload.append(writer.finish())
        return payload
    }

    static func makePPS() -> Data {
        var writer = BitWriter()
        writer.ue(0) // pic_parameter_set_id
        writer.ue(0) // seq_parameter_set_id
        var payload = Data([0x68])
        payload.append(writer.finish())
        return payload
    }

    /// 构造一个 VCL slice NAL。
    /// - type: 1（非 IDR）或 5（IDR）。
    /// - firstMB / frameNum / idrPicId：slice 头字段；非 IDR 时 frameNum 占 4 位。
    /// - sliceType：IDR 用 7（I），非 IDR 用 5（P）。
    static func makeSlice(type: UInt8, firstMB: Int, frameNum: Int?, idrPicId: Int?, sliceType: Int) -> Data {
        var writer = BitWriter()
        writer.ue(firstMB)
        writer.ue(sliceType)
        writer.ue(0) // pic_parameter_set_id
        if type == 5 {
            writer.ue(idrPicId ?? 0)
        } else {
            writer.u(frameNum ?? 0, 4)
        }
        var payload = Data([type == 5 ? 0x65 : 0x41])
        payload.append(writer.finish())
        payload.append(contentsOf: [UInt8](repeating: 0xAA, count: 4))
        return payload
    }

    static func annexB(_ nals: [Data]) -> Data {
        var out = Data()
        for nal in nals {
            out.append(contentsOf: [0, 0, 0, 1])
            out.append(nal)
        }
        return out
    }

    // MARK: - 真实 libx264 夹具（12 帧、每帧 2 slice；见 d02-evidence/x264-12f-s2.h264）

    /// 夹具原文 base64（2008 B；SHA-256 8b19051a59c58497db65cac0e136b5cc82cab600dab13a940bf5b2c2f50a4023）。
    static let fixtureBase64: String =
    "AAAAAWdCwAraEewEQAAAAwBAAAAeA8SJqAAAAAFozg/IAAABBgX//3PcRem95tlIt5Ys2CDZI+7v" +
    "eDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0g" +
    "Q29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0g" +
    "b3B0aW9uczogY2FiYWM9MCByZWY9MSBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1l" +
    "PWhleCBzdWJtZT0yIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9" +
    "MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZh" +
    "c3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRz" +
    "PTEgc2xpY2VkX3RocmVhZHM9MCBzbGljZXM9MiBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0w" +
    "IGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAg" +
    "a2V5aW50PTEwIGtleWludF9taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9v" +
    "a2FoZWFkPTEwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBt" +
    "YXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAWWIhAh/5F7EXigACAP4" +
    "oABSAMjFGZD4Acg/C/EB4APsHYQiFAUU+uYIM/A/zvw4QEvwQABsDKXAHGkNzHrHf22gBYhRVlFM" +
    "MU/QGBVJSJJcuEofhoq3SZ4XPxQADfgcCFAUBwADoAMADgK77fvbAw/fX7ezbYYf/D/hqKAAIFHi" +
    "gAG4Im9riAAIAAg8xAABAOHx40+BE1tn+J4aQSnIGJ4sJY60GeAAwPoCEUAAt+jv58AnmxdU1fXd" +
    "+COC29uhTnv/jwgsoACBAAGQOQAHAU8JzHr/gjcbBklcCmfn4Or4dfaH/8EWBskV4v04V/79+WWm" +
    "Z07/T/7BGcBqpp3ohr/8GHdgAAABZRIiECH8cBAMGA+KAAIA8ABLMWsipv0AKEA6AAXEQXAAAK46" +
    "LpgnGR6cJ7mKj9M4FQ64wd/BCBMQADCAAJDuQC4GUixABGVEODAzQz/QA9gepD7AD1JSCgwMd0Ho" +
    "tQ4R+4/L4VigAF8QPFYoABfVSgk1JX32DzF5ZZ68NAGABoHgAEBCn4P31QBvxFJvg8B4AJVIsEBj" +
    "KgZgFNjQQEHTL/6YbeKAAIDmD3weD4oABfHg+JPBcnVwLZo6VeRgNXfhgBHANhKBGBwwB5pFhAcy" +
    "qBA0jHAgbQdQBekPoB+kqIDox6gKj4B+QhAOKAAVvWLgAJxD8tRRKrRcAwcV4AMT3yegARuqYfh7" +
    "oAY9EXS18JBkIEAESABAPwBykQ64DchN5RTLErJ0i4BmQKjKBrD8GY/4QgLYAAAAAUGaICHEwAAA" +
    "AUESaICHLAAAAAFBmkAhxMAAAAFBEmkAlywAAAABQZpgJcTAAAABQRJpgJdda+rfVsAAAAABQZqA" +
    "JcTAAAABQRJqAJfxPVVXXCXdZaagAAAAAUGaoCXEwAAAAUESaoCXffd/XsAAAAABQZrAKcTAAAAB" +
    "QRJrAKfwRcnvJAAAAAFBmuApxMAAAAFBEmuAp3xPd3a1AAAAAUGbAC3EwAAAAUESbAC399V9a+rV" +
    "AAAAAUGbIDHEwAAAAUESbIDHLAAAAAFnQsAK2hHsBEAAAAMAQAAAHgPEiagAAAABaM4PyAAAAWWI" +
    "ggKf+Re0PFAAP+KAAQgDIym0PgByD8J58AJTsRsoOc+uYQfgP8V4cIL2BAAFQRCYEVGZj13VwA9F" +
    "OsKEIXdQGGpKlJcP/8NSxn8UAAn4YTgBoYABkBgCozvv87B/377fvbAw/+H/DRRQABAc8UAAvRYg" +
    "AIAAgywYAAQCh9nw72v4nhpBKcgAxPLFxFr4Z4AyAQUAAh+wsAJ7ybVPruvBHCkt1jlPfzeESYAA" +
    "gFBAAEwrADAQyOPX8F/PG0UOR+ug9EfaH/8EWBtJXltYN/797qDUztsp/0/+wRwGqud8jP/wYc+w" +
    "AAABZRIiCAp/HiAdgPigAH4ACuS6aW0ABgYHQAC4iLgAAEcvTB42eWCpyo/PDmLnAgbABgQAE4lA" +
    "uBlItAEZUQ4MKCH+gVAZSH2B6ksDBhCaHvjif/q8faHgsUAAjiPigAE9VAxXLfAxJyzCDeDgAIA0" +
    "MgBAltA9vmQaYG3jHgNAJFIsQAjKBoAGPpyCAfl/9JDgHFAAEA7B4fB4+KAARy2JPB0jpY1ujkkA" +
    "WRP7wwJQAFhJCEBzAAdpFkADMqhBpGOEG0WANpD6A/SVQ6NWBUf/RCLDxQACOf8ACaN3pgpuC//8" +
    "MHfAJ/Tu3gEenAd6wBj0TpLfA4C0CAtAAEB+A5SLVQEoi+aUY/DwGZAqMoPx6GU/4SBbAAAAAUGa" +
    "ID3EwAAAAUESaID3LA=="

    static func fixtureData() -> Data {
        // 夹具行内无空白：逐行拼合后一次解码。
        let compact = fixtureBase64.replacingOccurrences(of: "\n", with: "")
        guard let data = Data(base64Encoded: compact) else {
            XCTFail("fixture base64 decode failed")
            return Data()
        }
        return data
    }

    static func writeFixtureToTempFile() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("p47-au-fixture-\(UUID().uuidString).h264")
        try fixtureData().write(to: url)
        return url
    }

    // MARK: - AU-01～AU-07

    /// AU-01：同一图像的两 slice（first_mb 0／8、同一 frame_num）只成一个 AU。
    func testAU01_TwoSlicesSamePicture_OneAccessUnit() {
        let stream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 3, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 3, idrPicId: nil, sliceType: 5),
        ])
        let units = AnnexBParser.accessUnits(stream)
        XCTAssertEqual(units.count, 1, "two slices of one picture must be one access unit")
        XCTAssertEqual(units.first?.count, 4, "SPS+PPS+2 slices in one unit")
        XCTAssertEqual(AnnexBParser.legacyAccessUnitsForDiagnostics(stream).count, 2, "legacy must split (defect reference)")
    }

    /// AU-02：两帧 × 每帧两 slice → 恰两个 AU。
    func testAU02_TwoFramesTwoSlicesEach_TwoAccessUnits() {
        let stream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 2, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 2, idrPicId: nil, sliceType: 5),
        ])
        let units = AnnexBParser.accessUnits(stream)
        XCTAssertEqual(units.count, 2, "two pictures must be two access units")
        XCTAssertEqual(units.map { $0.count }, [4, 2])
        XCTAssertEqual(AnnexBParser.legacyAccessUnitsForDiagnostics(stream).count, 4, "legacy must double (defect reference)")
    }

    /// AU-03：SPS／PPS＋IDR 同属一个 AU，不单独成 AU；IDR 帧只计一个 AU。
    func testAU03_SPSPPSIDR_OneAccessUnit() {
        let stream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 5, firstMB: 0, frameNum: nil, idrPicId: 0, sliceType: 7),
            Self.makeSlice(type: 5, firstMB: 8, frameNum: nil, idrPicId: 0, sliceType: 7),
        ])
        let units = AnnexBParser.accessUnits(stream)
        XCTAssertEqual(units.count, 1)
        XCTAssertEqual(units.first?.map { AnnexBParser.nalUnitType($0) }, [7, 8, 5, 5])
    }

    /// AU-04：流尾仅含参数集的单元丢弃，不多计 AU。
    func testAU04_TrailingParameterSetsOnly_Discarded() {
        let stream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSPS(), Self.makePPS(),
        ])
        let (units, diagnostics) = AnnexBParser.accessUnitsWithDiagnostics(stream)
        XCTAssertEqual(units.count, 1, "trailing SPS/PPS must not add an access unit")
        XCTAssertTrue(diagnostics.contains { $0.contains("D02-DISCARD") }, "discard must be diagnosed, got \(diagnostics)")
    }

    /// AU-05：SPS 不作关键帧证明——回放源只认 IDR（type 5）。
    func testAU05_SPSIsNotKeyFrame() throws {
        // 含 SPS 但无 IDR 的单帧流：样本存在、不是关键帧。
        let nonKeyStream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 1, idrPicId: nil, sliceType: 5),
        ])
        let nonKeyURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("p47-au05-nonkey-\(UUID().uuidString).h264")
        try nonKeyStream.write(to: nonKeyURL)
        defer { try? FileManager.default.removeItem(at: nonKeyURL) }
        let nonKeySource = try ReplayVideoStreamSource(fileURL: nonKeyURL, frameRate: 60)
        let nonKeySample = nonKeySource.nextSample()
        XCTAssertNotNil(nonKeySample)
        XCTAssertEqual(nonKeySample?.isKeyFrame, false, "SPS must not prove a keyframe")
        XCTAssertNil(nonKeySource.nextSample(), "exactly one sample")

        // 含 IDR 的单帧流：是关键帧。
        let keyStream = Self.annexB([
            Self.makeSPS(), Self.makePPS(),
            Self.makeSlice(type: 5, firstMB: 0, frameNum: nil, idrPicId: 0, sliceType: 7),
            Self.makeSlice(type: 5, firstMB: 8, frameNum: nil, idrPicId: 0, sliceType: 7),
        ])
        let keyURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("p47-au05-key-\(UUID().uuidString).h264")
        try keyStream.write(to: keyURL)
        defer { try? FileManager.default.removeItem(at: keyURL) }
        let keySource = try ReplayVideoStreamSource(fileURL: keyURL, frameRate: 60)
        XCTAssertEqual(keySource.nextSample()?.isKeyFrame, true, "IDR must prove a keyframe")
    }

    /// AU-06：真实 libx264 夹具——旧算法 24 个 AU，新算法 12 个 AU；
    /// 回放 12 样本、关键帧 2（第 0、10 帧 IDR）。
    func testAU06_RealX264Fixture_TwelveFramesTwoKeyframes() throws {
        let data = Self.fixtureData()
        XCTAssertEqual(data.count, 2008, "fixture must be the recorded 2008-byte stream")
        let legacy = AnnexBParser.legacyAccessUnitsForDiagnostics(data)
        XCTAssertEqual(legacy.count, 24, "legacy must count 24 (defect reference)")
        let units = AnnexBParser.accessUnits(data)
        XCTAssertEqual(units.count, 12, "one access unit per frame")
        XCTAssertEqual(units[0].map { AnnexBParser.nalUnitType($0) }, [7, 8, 6, 5, 5], "frame 0: SPS+PPS+SEI+2 IDR slices")
        XCTAssertEqual(units[10].map { AnnexBParser.nalUnitType($0) }, [7, 8, 5, 5], "frame 10: SPS+PPS+2 IDR slices")
        for index in [1, 2, 3, 4, 5, 6, 7, 8, 9, 11] {
            XCTAssertEqual(units[index].map { AnnexBParser.nalUnitType($0) }, [1, 1], "frame \(index): 2 non-IDR slices")
        }
        let url = try Self.writeFixtureToTempFile()
        defer { try? FileManager.default.removeItem(at: url) }
        let source = try ReplayVideoStreamSource(fileURL: url, frameRate: 60)
        var readCount = 0
        var keyFrames = 0
        while let sample = source.nextSample() {
            readCount += 1
            if sample.isKeyFrame { keyFrames += 1 }
        }
        XCTAssertEqual(readCount, 12)
        XCTAssertEqual(keyFrames, 2, "keyframes at frames 0 and 10 only")
    }

    /// AU-07：流内无 SPS 时退化为仅按 first_mb_in_slice 分组，并记诊断。
    func testAU07_NoSPS_FallbackByFirstMB() {
        let stream = Self.annexB([
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 1, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 0, frameNum: 2, idrPicId: nil, sliceType: 5),
            Self.makeSlice(type: 1, firstMB: 8, frameNum: 2, idrPicId: nil, sliceType: 5),
        ])
        let (units, diagnostics) = AnnexBParser.accessUnitsWithDiagnostics(stream)
        XCTAssertEqual(units.count, 2, "fallback must still group two pictures")
        XCTAssertTrue(diagnostics.contains { $0.contains("D02-FALLBACK") }, "fallback must be diagnosed, got \(diagnostics)")
    }
}

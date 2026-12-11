// P47 D01 stage 3: actual VideoToolbox -> CVPixelBuffer -> Metal -> GPU readback.
// Decoder output attributes are intentionally unchanged pending this Apple-only evidence.
import XCTest
import Foundation
import CoreVideo
import IOSurface
import Metal
@testable import QFRemoteAppleRemoteCore

final class D01RealDecodeMetalTests: XCTestCase {
    // Read-only fixture splitter local to this new test; D02 AnnexB.swift is untouched.
    private static func nalUnits(_ data: Data) -> [Data] {
        let bytes = [UInt8](data)
        var starts: [(offset: Int, length: Int)] = []
        var i = 0
        while i + 3 <= bytes.count {
            if i + 4 <= bytes.count && Array(bytes[i..<(i + 4)]) == [0, 0, 0, 1] {
                starts.append((i, 4)); i += 4
            } else if Array(bytes[i..<(i + 3)]) == [0, 0, 1] {
                starts.append((i, 3)); i += 3
            } else { i += 1 }
        }
        return starts.enumerated().compactMap { index, start in
            let lower = start.offset + start.length
            let upper = index + 1 < starts.count ? starts[index + 1].offset : bytes.count
            return lower < upper ? Data(bytes[lower..<upper]) : nil
        }
    }

    private static func packedBGRA(_ buffer: CVPixelBuffer) throws -> [UInt8] {
        XCTAssertEqual(CVPixelBufferGetPixelFormatType(buffer), kCVPixelFormatType_32BGRA)
        let status = CVPixelBufferLockBaseAddress(buffer, .readOnly)
        XCTAssertEqual(status, kCVReturnSuccess)
        guard status == kCVReturnSuccess else { throw EvidenceError.bufferLockFailed }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let base = try XCTUnwrap(CVPixelBufferGetBaseAddress(buffer))
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        var bytes: [UInt8] = []
        for row in 0..<height {
            let first = base.advanced(by: row * stride).assumingMemoryBound(to: UInt8.self)
            bytes.append(contentsOf: UnsafeBufferPointer(start: first, count: width * 4))
        }
        return bytes
    }

    private enum EvidenceError: Error { case bufferLockFailed }

    func testRealDecode_OutputMapsToMetalAndGPUReadback() throws {
        let fixture = try XCTUnwrap(Data(base64Encoded: Self.fixtureBase64, options: .ignoreUnknownCharacters))
        XCTAssertEqual(fixture.count, 2008)
        let nals = Self.nalUnits(fixture)
        let sps = try XCTUnwrap(nals.first { $0.first.map { $0 & 0x1f } == 7 })
        let pps = try XCTUnwrap(nals.first { $0.first.map { $0 & 0x1f } == 8 })
        let start = try XCTUnwrap(nals.firstIndex { $0.first.map { $0 & 0x1f } == 5 })
        // Supplied x264 fixture's first frame has two adjacent IDR slices. Submit both
        // as one access unit; do not feed the entire 12-frame stream as one sample.
        let slices = nals[start...].prefix { $0.first.map { $0 & 0x1f } == 5 }
        XCTAssertEqual(slices.count, 2)
        var firstFrame = Data()
        for slice in slices { firstFrame.append(contentsOf: [0, 0, 0, 1]); firstFrame.append(slice) }
        let decoder = VideoToolboxRealDecoder()
        defer { decoder.invalidate() }
        let delivered = expectation(description: "actual VideoToolbox output")
        delivered.assertForOverFulfill = true
        let lock = NSLock()
        var outputs: [CVPixelBuffer] = []
        var failures: [String] = []
        decoder.onFrame = { _, buffer in
            lock.lock(); outputs.append(buffer); lock.unlock()
            delivered.fulfill()
        }
        decoder.onFailure = { reason in
            lock.lock(); failures.append(reason); lock.unlock()
            print("P47_D01_DECODE_FAILURE " + reason)
        }
        try decoder.configure(sps: sps, pps: pps)
        decoder.decodeAnnexB(firstFrame, presentationTimestampSeconds: 0, sequenceNumber: 1, isKeyFrame: true)
        wait(for: [delivered], timeout: 10)
        lock.lock(); let captured = outputs; let actualFailures = failures; lock.unlock()
        XCTAssertTrue(actualFailures.isEmpty, actualFailures.joined(separator: "; "))
        XCTAssertEqual(captured.count, 1)
        XCTAssertEqual(decoder.decodedCount, 1)
        let buffer = try XCTUnwrap(captured.first)
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        print("P47_D01_BUFFER_CASE actual_videotoolbox_output_unchanged_attributes")
        let source = renderer.upload(pixelBuffer: buffer)
        let diagnostic = try XCTUnwrap(renderer.lastUploadDiagnostic)
        // E02 must come from actual output, never from attributes we assume VT supplies.
        XCTAssertEqual(diagnostic.pixelFormat, kCVPixelFormatType_32BGRA)
        XCTAssertEqual(diagnostic.hasIOSurface, CVPixelBufferGetIOSurface(buffer) != nil)
        XCTAssertEqual(diagnostic.cvReturn, kCVReturnSuccess)
        XCTAssertTrue(diagnostic.hasCVMetalTexture)
        XCTAssertTrue(diagnostic.hasMTLTexture)
        let texture = try XCTUnwrap(source)
        defer { renderer.discardUpload(texture) }
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        let referenceBytes = try Self.packedBGRA(buffer)
        let rendered = try XCTUnwrap(renderer.renderOffscreen(source: texture, width: width, height: height))
        let actual = try XCTUnwrap(MetalTextureRenderer.readbackBGRA(texture: rendered))
        XCTAssertEqual(actual.count, width * height * 4)
        XCTAssertEqual(actual.count, referenceBytes.count)
        // Compare against actual decoded pixels, not a fabricated target array.
        let before = RealMetalRendererTests.channelMeans(referenceBytes)
        let after = RealMetalRendererTests.channelMeans(actual)
        XCTAssertLessThanOrEqual(abs(before.b - after.b), 1)
        XCTAssertLessThanOrEqual(abs(before.g - after.g), 1)
        XCTAssertLessThanOrEqual(abs(before.r - after.r), 1)
        XCTAssertEqual(renderer.lastRenderDiagnostic?.stage, .completed)
        XCTAssertEqual(renderer.uploadedCount, 1)
        XCTAssertEqual(renderer.renderedCount, 1)
    }

    // Input 08: 2008 bytes; SHA-256 8b19051a59c58497db65cac0e136b5cc82cab600dab13a940bf5b2c2f50a4023.
    // Full original stream embedded; no new binary repository asset.
    private static let fixtureBase64 = """
    AAAAAWdCwAraEewEQAAAAwBAAAAeA8SJqAAAAAFozg/IAAABBgX//3PcRem95tlIt5Ys2CDZI+7v
    eDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0g
    Q29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0g
    b3B0aW9uczogY2FiYWM9MCByZWY9MSBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1l
    PWhleCBzdWJtZT0yIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9
    MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZh
    c3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRz
    PTEgc2xpY2VkX3RocmVhZHM9MCBzbGljZXM9MiBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0w
    IGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAg
    a2V5aW50PTEwIGtleWludF9taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9v
    a2FoZWFkPTEwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBt
    YXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAWWIhAh/5F7EXigACAP4
    oABSAMjFGZD4Acg/C/EB4APsHYQiFAUU+uYIM/A/zvw4QEvwQABsDKXAHGkNzHrHf22gBYhRVlFM
    MU/QGBVJSJJcuEofhoq3SZ4XPxQADfgcCFAUBwADoAMADgK77fvbAw/fX7ezbYYf/D/hqKAAIFHi
    gAG4Im9riAAIAAg8xAABAOHx40+BE1tn+J4aQSnIGJ4sJY60GeAAwPoCEUAAt+jv58AnmxdU1fXd
    +COC29uhTnv/jwgsoACBAAGQOQAHAU8JzHr/gjcbBklcCmfn4Or4dfaH/8EWBskV4v04V/79+WWm
    Z07/T/7BGcBqpp3ohr/8GHdgAAABZRIiECH8cBAMGA+KAAIA8ABLMWsipv0AKEA6AAXEQXAAAK46
    LpgnGR6cJ7mKj9M4FQ64wd/BCBMQADCAAJDuQC4GUixABGVEODAzQz/QA9gepD7AD1JSCgwMd0Ho
    tQ4R+4/L4VigAF8QPFYoABfVSgk1JX32DzF5ZZ68NAGABoHgAEBCn4P31QBvxFJvg8B4AJVIsEBj
    KgZgFNjQQEHTL/6YbeKAAIDmD3weD4oABfHg+JPBcnVwLZo6VeRgNXfhgBHANhKBGBwwB5pFhAcy
    qBA0jHAgbQdQBekPoB+kqIDox6gKj4B+QhAOKAAVvWLgAJxD8tRRKrRcAwcV4AMT3yegARuqYfh7
    oAY9EXS18JBkIEAESABAPwBykQ64DchN5RTLErJ0i4BmQKjKBrD8GY/4QgLYAAAAAUGaICHEwAAA
    AUESaICHLAAAAAFBmkAhxMAAAAFBEmkAlywAAAABQZpgJcTAAAABQRJpgJdda+rfVsAAAAABQZqA
    JcTAAAABQRJqAJfxPVVXXCXdZaagAAAAAUGaoCXEwAAAAUESaoCXffd/XsAAAAABQZrAKcTAAAAB
    QRJrAKfwRcnvJAAAAAFBmuApxMAAAAFBEmuAp3xPd3a1AAAAAUGbAC3EwAAAAUESbAC399V9a+rV
    AAAAAUGbIDHEwAAAAUESbIDHLAAAAAFnQsAK2hHsBEAAAAMAQAAAHgPEiagAAAABaM4PyAAAAWWI
    ggKf+Re0PFAAP+KAAQgDIym0PgByD8J58AJTsRsoOc+uYQfgP8V4cIL2BAAFQRCYEVGZj13VwA9F
    OsKEIXdQGGpKlJcP/8NSxn8UAAn4YTgBoYABkBgCozvv87B/377fvbAw/+H/DRRQABAc8UAAvRYg
    AIAAgywYAAQCh9nw72v4nhpBKcgAxPLFxFr4Z4AyAQUAAh+wsAJ7ybVPruvBHCkt1jlPfzeESYAA
    gFBAAEwrADAQyOPX8F/PG0UOR+ug9EfaH/8EWBtJXltYN/797qDUztsp/0/+wRwGqud8jP/wYc+w
    AAABZRIiCAp/HiAdgPigAH4ACuS6aW0ABgYHQAC4iLgAAEcvTB42eWCpyo/PDmLnAgbABgQAE4lA
    uBlItAEZUQ4MKCH+gVAZSH2B6ksDBhCaHvjif/q8faHgsUAAjiPigAE9VAxXLfAxJyzCDeDgAIA0
    MgBAltA9vmQaYG3jHgNAJFIsQAjKBoAGPpyCAfl/9JDgHFAAEA7B4fB4+KAARy2JPB0jpY1ujkkA
    WRP7wwJQAFhJCEBzAAdpFkADMqhBpGOEG0WANpD6A/SVQ6NWBUf/RCLDxQACOf8ACaN3pgpuC//8
    MHfAJ/Tu3gEenAd6wBj0TpLfA4C0CAtAAEB+A5SLVQEoi+aUY/DwGZAqMoPx6GU/4SBbAAAAAUGa
    ID3EwAAAAUESaID3LA==
    """
}

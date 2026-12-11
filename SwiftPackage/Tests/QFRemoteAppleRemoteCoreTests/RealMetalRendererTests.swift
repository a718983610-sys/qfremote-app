// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实 Metal 测试：CVMetalTextureCache 真实上传、离屏渲染、像素回读。
// 全部在 macOS／iOS 真实 Metal 设备上执行，非合成记账。

import XCTest
import CoreVideo
import Metal
@testable import QFRemoteAppleRemoteCore

final class RealMetalRendererTests: XCTestCase {

    static func makeSolidPixelBuffer(width: Int = 8, height: Int = 8, b: UInt8, g: UInt8, r: UInt8) -> CVPixelBuffer? {
        var pixelBuffer: CVPixelBuffer?
        let attrs: [String: Any] = [
            kCVPixelBufferCGImageCompatibilityKey as String: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
        ]
        guard CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pixelBuffer) == kCVReturnSuccess,
              let pixelBuffer = pixelBuffer else { return nil }
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
        let base = CVPixelBufferGetBaseAddress(pixelBuffer)!
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        for y in 0..<height {
            let row = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
            for x in 0..<width {
                row[x * 4 + 0] = b
                row[x * 4 + 1] = g
                row[x * 4 + 2] = r
                row[x * 4 + 3] = 255
            }
        }
        return pixelBuffer
    }

    static func channelMeans(_ bytes: [UInt8]) -> (b: Double, g: Double, r: Double) {
        var bSum = 0, gSum = 0, rSum = 0
        let pixels = bytes.count / 4
        for i in stride(from: 0, to: bytes.count, by: 4) {
            bSum += Int(bytes[i])
            gSum += Int(bytes[i + 1])
            rSum += Int(bytes[i + 2])
        }
        let n = Double(pixels)
        return (Double(bSum) / n, Double(gSum) / n, Double(rSum) / n)
    }

    func testMetalDeviceAvailable() {
        XCTAssertNotNil(MTLCreateSystemDefaultDevice(), "runner must provide a Metal device")
    }

    func testMetalUpload_TexturePropertiesMatch() throws {
        guard let renderer = MetalTextureRenderer() else {
            XCTFail("MetalTextureRenderer init failed (no device or no texture cache)")
            return
        }
        guard let pixelBuffer = Self.makeSolidPixelBuffer(b: 0, g: 0, r: 255) else {
            XCTFail("cannot create test pixel buffer")
            return
        }
        guard let texture = renderer.upload(pixelBuffer: pixelBuffer) else {
            XCTFail("upload returned nil")
            return
        }
        XCTAssertEqual(texture.width, 8)
        XCTAssertEqual(texture.height, 8)
        XCTAssertEqual(texture.pixelFormat, .bgra8Unorm)
        XCTAssertEqual(renderer.uploadedCount, 1)
    }

    func testMetalOffscreenRender_PreservesColor() throws {
        guard let renderer = MetalTextureRenderer() else {
            XCTFail("MetalTextureRenderer init failed (no device or no texture cache)")
            return
        }
        guard let pixelBuffer = Self.makeSolidPixelBuffer(b: 0, g: 0, r: 255) else {
            XCTFail("cannot create test pixel buffer")
            return
        }
        guard let source = renderer.upload(pixelBuffer: pixelBuffer) else {
            XCTFail("upload returned nil")
            return
        }
        guard let rendered = renderer.renderOffscreen(source: source, width: 8, height: 8) else {
            XCTFail("renderOffscreen returned nil")
            return
        }
        guard let bytes = MetalTextureRenderer.readbackBGRA(texture: rendered) else {
            XCTFail("readback returned nil")
            return
        }
        XCTAssertEqual(bytes.count, 8 * 8 * 4)
        let means = Self.channelMeans(bytes)
        XCTAssertGreaterThan(means.r, 200, "red channel mean \(means.r)")
        XCTAssertLessThan(means.g, 60, "green channel mean \(means.g)")
        XCTAssertLessThan(means.b, 60, "blue channel mean \(means.b)")
        XCTAssertEqual(renderer.renderedCount, 1)
    }
}

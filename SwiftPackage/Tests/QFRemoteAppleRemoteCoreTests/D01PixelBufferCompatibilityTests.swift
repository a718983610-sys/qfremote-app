// P47 D01: real CoreVideo/Metal evidence; NOT_RUN until executed on Apple hardware/CI.
// The legacy helper below is the supplied pre-fix helper, renamed only.
import XCTest
import CoreVideo
import IOSurface
import Metal
@testable import QFRemoteAppleRemoteCore

final class D01PixelBufferCompatibilityTests: XCTestCase {
    private static func makeLegacyPixelBuffer(width: Int = 8, height: Int = 8, b: UInt8, g: UInt8, r: UInt8) -> CVPixelBuffer? {
        var pixelBuffer: CVPixelBuffer?
        let attrs = [
            kCVPixelBufferCGImageCompatibilityKey as String: kCFBooleanTrue,
            kCVPixelBufferCGBitmapContextCompatibilityKey as String: kCFBooleanTrue,
        ] as CFDictionary
        guard CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs, &pixelBuffer) == kCVReturnSuccess,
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

    func testOriginalAndCompatibleBuffers_RecordRealAPIResults() throws {
        let original = try XCTUnwrap(Self.makeLegacyPixelBuffer(b: 0, g: 0, r: 255))
        let legacyRenderer = try XCTUnwrap(MetalTextureRenderer())
        print("P47_D01_BUFFER_CASE original_attributes")
        let legacyTexture = legacyRenderer.upload(pixelBuffer: original)
        let old = try XCTUnwrap(legacyRenderer.lastUploadDiagnostic)
        XCTAssertEqual(old.pixelFormat, kCVPixelFormatType_32BGRA)
        XCTAssertEqual(old.width, 8)
        XCTAssertEqual(old.height, 8)
        XCTAssertEqual(old.hasIOSurface, CVPixelBufferGetIOSurface(original) != nil)
        // Observe, do not fabricate an old CVReturn or require every OS to fail identically.
        if let legacyTexture = legacyTexture {
            XCTAssertEqual(old.stage, .mapped)
            XCTAssertEqual(legacyRenderer.uploadedCount, 1)
            XCTAssertTrue(legacyRenderer.discardUpload(legacyTexture))
        } else {
            XCTAssertNotEqual(old.stage, .mapped)
            XCTAssertEqual(legacyRenderer.uploadedCount, 0)
        }

        let fixed = try XCTUnwrap(RealMetalRendererTests.makeSolidPixelBuffer(b: 0, g: 0, r: 255))
        XCTAssertNotNil(CVPixelBufferGetIOSurface(fixed))
        XCTAssertEqual(CVPixelBufferGetPixelFormatType(fixed), kCVPixelFormatType_32BGRA)
        XCTAssertEqual(CVPixelBufferGetPlaneCount(fixed), 0)
        XCTAssertGreaterThanOrEqual(CVPixelBufferGetBytesPerRow(fixed), 8 * 4)
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        print("P47_D01_BUFFER_CASE metal_iosurface_attributes")
        let texture = try XCTUnwrap(renderer.upload(pixelBuffer: fixed))
        defer { renderer.discardUpload(texture) }
        let new = try XCTUnwrap(renderer.lastUploadDiagnostic)
        XCTAssertEqual(new.cvReturn, kCVReturnSuccess)
        XCTAssertTrue(new.hasIOSurface)
        XCTAssertTrue(new.hasCVMetalTexture)
        XCTAssertTrue(new.hasMTLTexture)
        XCTAssertEqual(new.stage, .mapped)
        XCTAssertEqual(texture.width, 8)
        XCTAssertEqual(texture.height, 8)
        XCTAssertEqual(texture.pixelFormat, .bgra8Unorm)
        XCTAssertEqual(renderer.uploadedCount, 1)
    }

    func testIncompatibleFormat_RecordsActualFailureWithoutSuccessCounts() throws {
        // CI9 mapped this real IOSurface-backed OneComponent8 on both Apple runners.
        var oneComponent: CVPixelBuffer?
        let attrs: [String: Any] = [kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any]]
        let createStatus = CVPixelBufferCreate(kCFAllocatorDefault, 8, 8,
            kCVPixelFormatType_OneComponent8, attrs as CFDictionary, &oneComponent)
        XCTAssertEqual(createStatus, kCVReturnSuccess)
        let buffer = try XCTUnwrap(oneComponent)
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        print("P47_D01_BUFFER_CASE mapped_one_component_input")
        let texture = try XCTUnwrap(renderer.upload(pixelBuffer: buffer))
        defer { renderer.discardUpload(texture) }
        let mapped = try XCTUnwrap(renderer.lastUploadDiagnostic)
        XCTAssertEqual(mapped.pixelFormat, kCVPixelFormatType_OneComponent8)
        XCTAssertEqual(mapped.cvReturn, kCVReturnSuccess)
        XCTAssertTrue(mapped.hasCVMetalTexture)
        XCTAssertTrue(mapped.hasMTLTexture)
        XCTAssertEqual(mapped.stage, .mapped)
        XCTAssertEqual(renderer.uploadedCount, 1)
        XCTAssertEqual(renderer.renderedCount, 0)

        // Exercise the real cache failure separately, using the legacy non-IOSurface input.
        let legacy = try XCTUnwrap(Self.makeLegacyPixelBuffer(b: 0, g: 0, r: 255))
        XCTAssertNil(CVPixelBufferGetIOSurface(legacy))
        let failedRenderer = try XCTUnwrap(MetalTextureRenderer())
        print("P47_D01_BUFFER_CASE legacy_without_iosurface_failure")
        XCTAssertNil(failedRenderer.upload(pixelBuffer: legacy))
        let diagnostic = try XCTUnwrap(failedRenderer.lastUploadDiagnostic)
        XCTAssertEqual(diagnostic.pixelFormat, kCVPixelFormatType_32BGRA)
        XCTAssertFalse(diagnostic.hasIOSurface)
        XCTAssertFalse(diagnostic.hasMTLTexture)
        XCTAssertNotEqual(diagnostic.stage, .mapped)
        if diagnostic.cvReturn != kCVReturnSuccess {
            XCTAssertEqual(diagnostic.stage, .mappingFailed)
        } else if !diagnostic.hasCVMetalTexture {
            XCTAssertEqual(diagnostic.stage, .cvTextureMissing)
        } else {
            XCTAssertEqual(diagnostic.stage, .metalTextureMissing)
        }
        XCTAssertEqual(failedRenderer.uploadedCount, 0)
        XCTAssertEqual(failedRenderer.renderedCount, 0)
    }

    func testRenderFailure_DoesNotCountAndCanRetryBeforeSubmission() throws {
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        let buffer = try XCTUnwrap(RealMetalRendererTests.makeSolidPixelBuffer(b: 0, g: 0, r: 255))
        let source = try XCTUnwrap(renderer.upload(pixelBuffer: buffer))
        defer { renderer.discardUpload(source) }
        XCTAssertNil(renderer.renderOffscreen(source: source, width: 0, height: 8))
        XCTAssertEqual(renderer.lastRenderDiagnostic?.stage, .invalidDimensions)
        XCTAssertEqual(renderer.uploadedCount, 1)
        XCTAssertEqual(renderer.renderedCount, 0)
        let output = try XCTUnwrap(renderer.renderOffscreen(source: source, width: 8, height: 8))
        XCTAssertEqual(renderer.lastRenderDiagnostic?.stage, .completed)
        XCTAssertEqual(renderer.lastRenderDiagnostic?.commandBufferStatus, MTLCommandBufferStatus.completed.rawValue)
        XCTAssertNil(renderer.lastRenderDiagnostic?.error)
        XCTAssertEqual(try XCTUnwrap(MetalTextureRenderer.readbackBGRA(texture: output)).count, 256)
        XCTAssertEqual(renderer.renderedCount, 1)
        // Completed submissions release the lease, so reuse cannot touch released CoreVideo owners.
        XCTAssertNil(renderer.renderOffscreen(source: source, width: 8, height: 8))
        XCTAssertEqual(renderer.lastRenderDiagnostic?.stage, .sourceNotRetained)
        XCTAssertEqual(renderer.renderedCount, 1)
    }

    func testMultipleOutstandingUploads_RetainTheirOwnCoreVideoOwners() throws {
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        func makeSource() throws -> MTLTexture {
            let buffer = try XCTUnwrap(RealMetalRendererTests.makeSolidPixelBuffer(b: 0, g: 0, r: 255))
            return try XCTUnwrap(renderer.upload(pixelBuffer: buffer))
        }
        let first = try makeSource()
        let second = try makeSource()
        defer { renderer.discardUpload(first); renderer.discardUpload(second) }
        // Original CVPixelBuffer locals are out of scope; render in reverse upload order.
        for source in [second, first] {
            let output = try XCTUnwrap(renderer.renderOffscreen(source: source, width: 8, height: 8))
            let bytes = try XCTUnwrap(MetalTextureRenderer.readbackBGRA(texture: output))
            XCTAssertEqual(bytes.count, 256)
            let means = RealMetalRendererTests.channelMeans(bytes)
            XCTAssertGreaterThan(means.r, 200)
            XCTAssertLessThan(means.g, 60)
            XCTAssertLessThan(means.b, 60)
        }
        XCTAssertEqual(renderer.uploadedCount, 2)
        XCTAssertEqual(renderer.renderedCount, 2)
        XCTAssertFalse(renderer.discardUpload(first))
        XCTAssertFalse(renderer.discardUpload(second))
    }

    func testDiscardedUpload_CannotRenderOrIncreaseCounts() throws {
        let renderer = try XCTUnwrap(MetalTextureRenderer())
        let buffer = try XCTUnwrap(RealMetalRendererTests.makeSolidPixelBuffer(b: 0, g: 0, r: 255))
        let source = try XCTUnwrap(renderer.upload(pixelBuffer: buffer))
        XCTAssertTrue(renderer.discardUpload(source))
        XCTAssertFalse(renderer.discardUpload(source))
        XCTAssertNil(renderer.renderOffscreen(source: source, width: 8, height: 8))
        XCTAssertEqual(renderer.lastRenderDiagnostic?.stage, .sourceNotRetained)
        XCTAssertEqual(renderer.uploadedCount, 1)
        XCTAssertEqual(renderer.renderedCount, 0)
    }

    func testGPUCompletionGate_RejectsNonCompletedStatusAndActualError() {
        // Pure result-gate unit test ONLY, not simulated GPU acceptance.
        for status in [MTLCommandBufferStatus.notEnqueued, .enqueued, .committed, .scheduled, .error] {
            XCTAssertFalse(MetalTextureRenderer.gpuCompletedSuccessfully(status: status, error: nil))
        }
        let error = NSError(domain: "P47D01ResultGateTest", code: 1)
        XCTAssertFalse(MetalTextureRenderer.gpuCompletedSuccessfully(status: .error, error: error))
        XCTAssertFalse(MetalTextureRenderer.gpuCompletedSuccessfully(status: .completed, error: error))
        XCTAssertTrue(MetalTextureRenderer.gpuCompletedSuccessfully(status: .completed, error: nil))
    }
}

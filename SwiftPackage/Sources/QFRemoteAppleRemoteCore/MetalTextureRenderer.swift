// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实 Metal 纹理上传与离屏渲染：CVMetalTextureCache 从 CVPixelBuffer 建纹理、
// 内嵌 shader 全屏四边形渲染到自建离屏纹理、CPU 回读像素。
// 不依赖真实显示器；CADisplayLink 节拍见 DisplayTick.swift。
// 与 MetalRendererSkeleton 的区别：骨架只记账不渲染；本类真实调用 Metal。

import Foundation
import CoreGraphics
import Metal
import CoreVideo
import IOSurface

/// 实际 CoreVideo 调用的观测值；不推测未发生的返回码。
public struct MetalUploadDiagnostic {
    public enum Stage: String {
        case mapped, mappingFailed, cvTextureMissing, metalTextureMissing
    }
    public let pixelFormat: OSType
    public let width: Int
    public let height: Int
    public let planeCount: Int
    public let bytesPerRow: Int
    public let hasIOSurface: Bool
    public let cvReturn: CVReturn
    public let hasCVMetalTexture: Bool
    public let hasMTLTexture: Bool
    public let stage: Stage
}

public struct MetalRenderDiagnostic {
    public enum Stage: String {
        case invalidDimensions, sourceNotRetained, pipelineUnavailable, commandBufferUnavailable
        case destinationUnavailable, encoderUnavailable, gpuFailed, completed
    }
    public let stage: Stage
    public let commandBufferStatus: UInt?
    public let error: String?
}

/// 真实 Metal 纹理上传与离屏渲染器。
public final class MetalTextureRenderer {
    public let device: MTLDevice
    private let textureCache: CVMetalTextureCache
    private let commandQueue: MTLCommandQueue
    private var pipelineState: MTLRenderPipelineState?
    private struct UploadResources {
        let pixelBuffer: CVPixelBuffer
        let cvTexture: CVMetalTexture
    }
    // A returned upload is consumed by one terminal GPU submission, or explicitly discarded.
    // Retain every outstanding upload, not merely the most recent frame.
    private var pendingUploads: [ObjectIdentifier: UploadResources] = [:]
    private let operationLock = NSLock()
    public private(set) var lastRenderDiagnostic: MetalRenderDiagnostic?
    public private(set) var lastUploadDiagnostic: MetalUploadDiagnostic?
    public private(set) var uploadedCount = 0
    public private(set) var renderedCount = 0

    /// 设备不可用（无 Metal 设备）时返回 nil，不冒充可用。
    public init?() {
        guard let device = MTLCreateSystemDefaultDevice(),
              let queue = device.makeCommandQueue() else { return nil }
        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
              let cache = cache else { return nil }
        self.device = device
        self.commandQueue = queue
        self.textureCache = cache
    }

    /// 从 CVPixelBuffer 上传纹理（真实 CVMetalTextureCache 调用）。
    /// 返回 nil 表示上传失败（调用方不得把 nil 当作已渲染）。
    public func upload(pixelBuffer: CVPixelBuffer) -> MTLTexture? {
        operationLock.lock()
        defer { operationLock.unlock() }
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        var cvTexture: CVMetalTexture?
        let status = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault,
            textureCache,
            pixelBuffer,
            nil,
            .bgra8Unorm,
            width,
            height,
            0,
            &cvTexture)
        let texture = cvTexture.flatMap { CVMetalTextureGetTexture($0) }
        let stage: MetalUploadDiagnostic.Stage
        if status != kCVReturnSuccess { stage = .mappingFailed }
        else if cvTexture == nil { stage = .cvTextureMissing }
        else if texture == nil { stage = .metalTextureMissing }
        else { stage = .mapped }
        let diagnostic = MetalUploadDiagnostic(
            pixelFormat: CVPixelBufferGetPixelFormatType(pixelBuffer),
            width: width, height: height,
            planeCount: CVPixelBufferGetPlaneCount(pixelBuffer),
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
            hasIOSurface: CVPixelBufferGetIOSurface(pixelBuffer) != nil,
            cvReturn: status, hasCVMetalTexture: cvTexture != nil,
            hasMTLTexture: texture != nil, stage: stage)
        lastUploadDiagnostic = diagnostic
        Self.logUpload(diagnostic)
        guard status == kCVReturnSuccess, let cvTexture = cvTexture,
              let texture = texture else { return nil }
        pendingUploads[ObjectIdentifier(texture)] = UploadResources(
            pixelBuffer: pixelBuffer, cvTexture: cvTexture)
        uploadedCount += 1
        return texture
    }

    /// 未渲染的丢帧须显式释放；不会改变成功计数。
    /// renderOffscreen 的终结 GPU 提交会自动消费对应上传；再次渲染须重新上传。
    @discardableResult
    public func discardUpload(_ source: MTLTexture) -> Bool {
        operationLock.lock()
        defer { operationLock.unlock() }
        return pendingUploads.removeValue(forKey: ObjectIdentifier(source)) != nil
    }

    /// 离屏渲染：只接受本实例持有资源的上传结果；同步等待真实 GPU 完成。
    /// 编码前失败保留上传，允许修正参数重试；提交后（成功或失败）消费上传。
    public func renderOffscreen(source: MTLTexture, width: Int, height: Int) -> MTLTexture? {
        operationLock.lock()
        defer { operationLock.unlock() }
        guard width > 0, height > 0 else { return renderFailure(.invalidDimensions) }
        let sourceID = ObjectIdentifier(source)
        guard let resources = pendingUploads[sourceID] else { return renderFailure(.sourceNotRetained) }
        guard let pipeline = makePipeline() else { return renderFailure(.pipelineUnavailable) }
        guard let commandBuffer = commandQueue.makeCommandBuffer() else { return renderFailure(.commandBufferUnavailable) }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .shared
        guard let destination = device.makeTexture(descriptor: descriptor) else { return renderFailure(.destinationUnavailable) }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = destination
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else { return renderFailure(.encoderUnavailable) }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(source, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        // Keep both CoreVideo owners and Metal textures alive through the synchronous fence.
        // No completion handler captures self; no texture->CVMetalTexture ownership cycle.
        return withExtendedLifetime((resources, source, destination)) {
            commandBuffer.commit()
            commandBuffer.waitUntilCompleted()
            defer { pendingUploads.removeValue(forKey: sourceID) }
            let error = commandBuffer.error
            guard Self.gpuCompletedSuccessfully(status: commandBuffer.status, error: error) else {
                return renderFailure(.gpuFailed, status: commandBuffer.status, error: error)
            }
            lastRenderDiagnostic = MetalRenderDiagnostic(
                stage: .completed, commandBufferStatus: commandBuffer.status.rawValue, error: nil)
            renderedCount += 1
            print("P47_D01_RENDER_COMPLETE status=\(commandBuffer.status.rawValue) renderedCount=\(renderedCount) error=nil")
            return destination
        }
    }

    /// 纯结果门测试与真实 commandBuffer 共用；不把该逻辑测试当作 GPU 执行证明。
    static func gpuCompletedSuccessfully(status: MTLCommandBufferStatus, error: Error?) -> Bool {
        status == .completed && error == nil
    }

    private func renderFailure(_ stage: MetalRenderDiagnostic.Stage,
                               status: MTLCommandBufferStatus? = nil, error: Error? = nil) -> MTLTexture? {
        let actualError = error.map { String(reflecting: $0) }
        lastRenderDiagnostic = MetalRenderDiagnostic(
            stage: stage, commandBufferStatus: status?.rawValue, error: actualError)
        var fields: [String: Any] = ["stage": stage.rawValue]
        if let status = status { fields["commandBufferStatus"] = status.rawValue }
        if let actualError = actualError { fields["error"] = actualError }
        if let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("P47_D01_RENDER_FAILURE " + text)
        }
        return nil
    }

    /// 回读纹理像素（BGRA，每像素 4 字节，行优先）。
    public static func readbackBGRA(texture: MTLTexture) -> [UInt8]? {
        let width = texture.width, height = texture.height
        guard width > 0, height > 0 else { return nil }
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let region = MTLRegionMake2D(0, 0, width, height)
        texture.getBytes(&bytes, bytesPerRow: width * 4, from: region, mipmapLevel: 0)
        return bytes
    }

    private static func logUpload(_ value: MetalUploadDiagnostic) {
        let fields: [String: Any] = [
            "pixelFormat": value.pixelFormat, "width": value.width, "height": value.height,
            "planeCount": value.planeCount, "bytesPerRow": value.bytesPerRow,
            "hasIOSurface": value.hasIOSurface, "cvReturn": value.cvReturn,
            "hasCVMetalTexture": value.hasCVMetalTexture, "hasMTLTexture": value.hasMTLTexture,
            "stage": value.stage.rawValue,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("P47_D01_UPLOAD " + text)
        }
    }

    private func makePipeline() -> MTLRenderPipelineState? {
        if let pipelineState = pipelineState { return pipelineState }
        let shader = """
        #include <metal_stdlib>
        using namespace metal;
        struct VSOut { float4 position [[position]]; float2 texCoord; };
        vertex VSOut passthroughVertex(uint vid [[vertex_id]]) {
            float2 pos[3] = { float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0) };
            float2 uv[3] = { float2(0.0, 1.0), float2(2.0, 1.0), float2(0.0, -1.0) };
            VSOut out; out.position = float4(pos[vid], 0.0, 1.0); out.texCoord = uv[vid]; return out;
        }
        fragment float4 passthroughFragment(VSOut in [[stage_in]], texture2d<float> tex [[texture(0)]]) {
            constexpr sampler s(address::clamp_to_edge, filter::linear);
            return tex.sample(s, in.texCoord);
        }
        """
        guard let library = try? device.makeLibrary(source: shader, options: nil),
              let vertex = library.makeFunction(name: "passthroughVertex"),
              let fragment = library.makeFunction(name: "passthroughFragment") else { return nil }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = vertex
        descriptor.fragmentFunction = fragment
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        guard let state = try? device.makeRenderPipelineState(descriptor: descriptor) else { return nil }
        pipelineState = state
        return state
    }
}

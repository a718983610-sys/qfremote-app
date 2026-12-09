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

/// 真实 Metal 纹理上传与离屏渲染器。
public final class MetalTextureRenderer {
    public let device: MTLDevice
    private let textureCache: CVMetalTextureCache
    private let commandQueue: MTLCommandQueue
    private var pipelineState: MTLRenderPipelineState?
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
        guard status == kCVReturnSuccess, let cvTexture = cvTexture,
              let texture = CVMetalTextureGetTexture(cvTexture) else { return nil }
        uploadedCount += 1
        return texture
    }

    /// 离屏渲染：把源纹理经全屏四边形渲染到指定尺寸的新纹理并返回。
    /// 渲染完成后才返回（waitUntilCompleted），调用方可立即回读。
    public func renderOffscreen(source: MTLTexture, width: Int, height: Int) -> MTLTexture? {
        guard let pipeline = makePipeline(),
              let commandBuffer = commandQueue.makeCommandBuffer() else { return nil }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .shared
        guard let destination = device.makeTexture(descriptor: descriptor) else { return nil }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = destination
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(source, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        renderedCount += 1
        return destination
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

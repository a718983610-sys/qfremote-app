// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
import CoreGraphics

/// 远端桌面尺寸（像素）。
public struct RemoteDesktopSize: Equatable {
    public let width: Double
    public let height: Double
    public init(width: Double, height: Double) {
        self.width = width; self.height = height
    }
}

/// 视图坐标点（点，pt）。
public struct ViewPoint: Equatable {
    public let x: Double
    public let y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

/// 远端桌面坐标点（像素）。
public struct RemotePoint: Equatable {
    public let x: Double
    public let y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

/// 坐标映射结果：落在实际显示区域内得远端坐标，落在黑边／裁剪区外则无映射。
public enum CoordinateMapping: Equatable {
    case mapped(RemotePoint)
    case outsideDisplayedArea
}

/// 坐标换算：以渲染画面实际显示区域为基准，含黑边／填充模式下的换算。
/// 换算样例（逐个验算，见 Tests/CoordinateTransformTests.swift 与 REPORT.md §四）：
/// - 例 A aspectFit：远端 1920×1080，视图 384×216，点 (192,108) → (960,540)。
/// - 例 B aspectFit（留黑边）：远端 1920×1080，视图 390×844，点 (195,422) → (960,540)；点 (195,100) 落在黑边 → 无映射。
/// - 例 C aspectFill（裁剪）：远端 1280×720，视图 844×390，点 (422,195) → (640,360)。
/// - 例 D stretch：远端 1920×1080，视图 390×844，点 (195,422) → (960,540)。
public enum CoordinateTransform {
    /// 给定填充模式与尺寸，返回（横向缩放，纵向缩放，横向偏移，纵向偏移）。
    /// 偏移为显示区域左上角在视图中的位置；aspectFill 下偏移可为负（裁剪侧）。
    public static func scaleAndOffsets(fillMode: FillMode, viewSize: CGSize, remoteSize: RemoteDesktopSize) -> (scaleX: Double, scaleY: Double, offsetX: Double, offsetY: Double) {
        guard viewSize.width > 0, viewSize.height > 0, remoteSize.width > 0, remoteSize.height > 0 else {
            return (0, 0, 0, 0)
        }
        let scaleX = Double(viewSize.width) / remoteSize.width
        let scaleY = Double(viewSize.height) / remoteSize.height
        switch fillMode {
        case .aspectFit:
            let scale = min(scaleX, scaleY)
            let displayedWidth = remoteSize.width * scale
            let displayedHeight = remoteSize.height * scale
            return (scale, scale, (Double(viewSize.width) - displayedWidth) / 2, (Double(viewSize.height) - displayedHeight) / 2)
        case .aspectFill:
            let scale = max(scaleX, scaleY)
            let displayedWidth = remoteSize.width * scale
            let displayedHeight = remoteSize.height * scale
            return (scale, scale, (Double(viewSize.width) - displayedWidth) / 2, (Double(viewSize.height) - displayedHeight) / 2)
        case .stretch:
            return (scaleX, scaleY, 0, 0)
        }
    }

    /// 视图点换算为远端桌面点。落在实际显示区域外返回 .outsideDisplayedArea。
    public static func viewPointToRemote(_ point: ViewPoint, fillMode: FillMode, viewSize: CGSize, remoteSize: RemoteDesktopSize) -> CoordinateMapping {
        let (scaleX, scaleY, offsetX, offsetY) = scaleAndOffsets(fillMode: fillMode, viewSize: viewSize, remoteSize: remoteSize)
        guard scaleX > 0, scaleY > 0 else { return .outsideDisplayedArea }
        let displayedWidth = remoteSize.width * scaleX
        let displayedHeight = remoteSize.height * scaleY
        let localX = point.x - offsetX
        let localY = point.y - offsetY
        guard localX >= 0, localY >= 0, localX < displayedWidth, localY < displayedHeight else {
            return .outsideDisplayedArea
        }
        return .mapped(RemotePoint(x: localX / scaleX, y: localY / scaleY))
    }
}

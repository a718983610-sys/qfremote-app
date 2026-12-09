// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
import CoreGraphics

/// 触摸手势（iPhone／iPad 输入侧）。
public enum TouchGesture: Equatable {
    case singleTap
    case drag
    case longPress
    case twoFingerScroll(deltaX: Double, deltaY: Double)
    case twoFingerZoom
    case twoFingerTap
    case textInput(String)
    case functionKey(FunctionKey)
}

/// 功能键。
public enum FunctionKey: String, Equatable, CaseIterable {
    case escape
    case enter
    case backspace
    case arrowUp
    case arrowDown
    case arrowLeft
    case arrowRight
    case tab
}

/// 鼠标按键。
public enum MouseButton: String, Equatable {
    case left
    case right
    case middle
}

/// 远端输入事件（发往被控端的协议动作）。
public enum RemoteInputEvent: Equatable {
    case mouseMove(point: RemotePoint)
    case mouseDown(button: MouseButton, point: RemotePoint)
    case mouseUp(button: MouseButton, point: RemotePoint)
    case mouseWheel(deltaX: Double, deltaY: Double)
    case keyDown(key: String)
    case keyUp(key: String)
    case textInput(String)
}

/// 触摸→远端键鼠映射。
/// 映射全表见 REPORT.md §四。以下两条为硬口径：
/// 1. 文本输入不走 /text（共享合同红线：/text 禁用合同不得变更），逐字符发 keyDown／keyUp。
/// 2. 协议层无对应动词的手势（如双指缩放）明示不支持，返回空事件＋原因，不留假入口。
public enum RemoteInputMapper {
    /// 映射一次手势。返回事件序列；无法映射时返回空数组并在 unsupportedReason 中写明原因。
    public static func map(
        gesture: TouchGesture,
        at viewPoint: ViewPoint,
        fillMode: FillMode,
        viewSize: CGSize,
        remoteSize: RemoteDesktopSize,
        unsupportedReason: inout String?
    ) -> [RemoteInputEvent] {
        unsupportedReason = nil
        switch gesture {
        case .twoFingerZoom:
            // 协议层无桌面缩放动词：明示不支持，不留假入口。
            unsupportedReason = "two-finger zoom has no remote protocol verb; not mapped"
            return []
        case .textInput(let text):
            // 不走 /text（合同禁用），逐字符发 keyDown／keyUp。
            return text.flatMap { character in
                [RemoteInputEvent.keyDown(key: String(character)), RemoteInputEvent.keyUp(key: String(character))]
            }
        case .functionKey(let key):
            return [.keyDown(key: key.rawValue), .keyUp(key: key.rawValue)]
        case .twoFingerScroll(let deltaX, let deltaY):
            return [.mouseWheel(deltaX: deltaX, deltaY: deltaY)]
        case .singleTap, .drag, .longPress, .twoFingerTap:
            guard case let .mapped(point) = CoordinateTransform.viewPointToRemote(viewPoint, fillMode: fillMode, viewSize: viewSize, remoteSize: remoteSize) else {
                unsupportedReason = "touch point is outside the displayed area"
                return []
            }
            switch gesture {
            case .singleTap:
                return [.mouseDown(button: .left, point: point), .mouseUp(button: .left, point: point)]
            case .drag:
                return [.mouseDown(button: .left, point: point), .mouseMove(point: point), .mouseUp(button: .left, point: point)]
            case .longPress, .twoFingerTap:
                // 右键等价手势：长按（≥0.5 秒，候选值）或双指点按。
                return [.mouseDown(button: .right, point: point), .mouseUp(button: .right, point: point)]
            default:
                return []
            }
        }
    }
}

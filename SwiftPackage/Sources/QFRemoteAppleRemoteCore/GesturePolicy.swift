// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 多点触控与手势冲突处理口径。
/// 本文件内全部阈值均为候选值（合同 V2 未规定），待 P47／真机阶段定稿；
/// 候选值不得在 REPORT 或代码注释中写成已定稿数值。
public enum GesturePolicy {
    /// 滚动与拖动判定：单指位移 ≥ 10 pt 且主方向为纵向时判为滚动，否则判为拖动。
    /// 候选值、待 P47／真机阶段定稿。
    public static let scrollVsDragDisplacementThresholdPoints: Double = 10
    /// 长按判定最短持续时间（秒）。候选值、待 P47／真机阶段定稿。
    public static let longPressMinimumDurationSeconds: Double = 0.5
    /// 双指点按两指落下的最大时间差（秒）。候选值、待 P47／真机阶段定稿。
    public static let twoFingerTapMaxIntervalSeconds: Double = 0.3
    /// 同时参与手势判定的最多手指数量。候选值、待 P47／真机阶段定稿。
    /// 第 3 指落下时取消当前手势并忽略本次触摸序列。
    public static let maxSimultaneousFingers = 2
    /// 双指滚动方向：与远端滚轮方向一致（上滑内容上移为负增量，由调用方按平台约定换算）。
    public static let scrollDirectionMatchesRemoteWheel = true

    /// 滚动与拖动判定。displacementPoints 为单指位移（pt），isPrimarilyVertical 为主方向是否纵向。
    public static func classifySingleFingerMove(displacementPoints: Double, isPrimarilyVertical: Bool) -> SingleFingerMoveClassification {
        if displacementPoints >= scrollVsDragDisplacementThresholdPoints && isPrimarilyVertical {
            return .scroll
        }
        return .drag
    }
}

/// 单指移动分类。
public enum SingleFingerMoveClassification: Equatable {
    case scroll
    case drag
}

/// 平台或协议层做不到的映射登记（明示标记，不留假入口）。
public enum UnsupportedMapping: String, Equatable, CaseIterable {
    /// 双指缩放：协议层无桌面缩放动词。
    case twoFingerZoom = "two-finger zoom: no remote protocol verb"
    /// 三指及以上手势：超出本包手势判定范围。
    case threeOrMoreFingers = "three-or-more-finger gestures: out of scope for this package"
    /// 压感／笔触压力：协议层无压力通道。
    case pressureInput = "pressure input: no protocol channel"
    /// 悬停（无接触移动）：iPhone 触摸无悬停事件源。
    case hoverWithoutTouch = "hover without touch: no touch event source on iPhone"
}

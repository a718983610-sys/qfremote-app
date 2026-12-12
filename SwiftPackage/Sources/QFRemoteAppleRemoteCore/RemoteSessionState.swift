// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 远控会话状态。取值与共享合同 V2 §一会话状态枚举逐项对应，
/// 不扩展枚举；健康异常不改变本字段的取值含义（合同 V2 §一）。
public enum RemoteSessionState: String, Equatable, CaseIterable {
    case idle
    case opening
    case live
    case closing
}

/// 断线重连阶段（会话状态之内的子相位，不扩展 RemoteSessionState 枚举）。
public enum ReconnectPhase: String, Equatable {
    case none
    case scheduled
    case active
}

/// 会话状态机事件（每项对应状态机全表中的一条迁移触发条件）。
public enum RemoteSessionEvent: Equatable {
    case openRequested
    case openRefusedAuth
    case openRefusedQuota
    case ackCompletedFirstFrameVerified
    case openTimedOut
    case notifyAckTimedOut
    case manualCloseRequested
    case transportFailedDuringOpening
    case reconnectAttemptsExhausted
    case rttFirstTimeout
    case rttSecondTimeout
    case transportLostInLive
    case idleTimedOut
    case absoluteLimitReached
    case leaseExpired
    case manualKill
    case pongTimeoutsExceeded
    case refreshFailuresExceeded
    case reconnectSucceededFirstFrameVerified
    case cleanupCompleted
    case cleanupTimedOut
    case leaseRenewed
    case desktopHealthDead
    case authorizationRevoked
}

/// 状态机迁移表的一行。
public struct RemoteSessionTransition: Equatable {
    public let id: String
    public let from: RemoteSessionState
    public let event: RemoteSessionEvent
    public let to: RemoteSessionState
    /// 迁移导致会话关闭时登记的关闭原因；非关闭迁移为 nil。
    public let closeReason: RemoteSessionCloseReason?
    /// 阈值／规则出处：合同 V2 有规定的写合同章节，无规定的写「候选值、待 P47／真机阶段定稿」。
    public let thresholdSource: String
    public init(id: String, from: RemoteSessionState, event: RemoteSessionEvent, to: RemoteSessionState, closeReason: RemoteSessionCloseReason? = nil, thresholdSource: String) {
        self.id = id; self.from = from; self.event = event; self.to = to
        self.closeReason = closeReason; self.thresholdSource = thresholdSource
    }
}

/// 断线重连状态机全表（T01–T24）。与 REPORT.md §二逐行对应。
/// 阈值出处：合同 V2 §十期限表（RTT 10 秒／8 秒、Ping 15 秒／Pong 10 秒、空闲 120 秒、
/// 绝对 30 分钟、租约 10 分钟／续期 60 秒、恢复退避 3／10／30／60 秒、人工 kill 冷却 5 分钟、
/// ACK 后连接 90 秒硬上限、初始完整画面验证 15 秒、关闭清理等待 5 秒）。
public enum RemoteSessionStateMachine {
    public static let transitions: [RemoteSessionTransition] = [
        RemoteSessionTransition(id: "T01", from: .idle, event: .openRequested, to: .opening, thresholdSource: "合同 V2 §一：会话身份有效（sessionId＋generation）方可进入 opening"),
        RemoteSessionTransition(id: "T02", from: .idle, event: .openRefusedAuth, to: .idle, thresholdSource: "核心层 AccountSession 非 authenticated：拒绝开会话，不建第二套会话状态"),
        RemoteSessionTransition(id: "T03", from: .idle, event: .openRefusedQuota, to: .idle, thresholdSource: "核心层 DeviceRegistry.bindingDecision 拒绝：拒绝开会话"),
        RemoteSessionTransition(id: "T04", from: .opening, event: .ackCompletedFirstFrameVerified, to: .live, thresholdSource: "合同 V2 §十：ACK 完成后 90 秒硬上限内完成连接，初始完整画面验证 15 秒"),
        RemoteSessionTransition(id: "T05", from: .opening, event: .openTimedOut, to: .closing, closeReason: .openTimeout, thresholdSource: "合同 V2 §十：ACK 完成后全部连接阶段 90 秒硬上限"),
        RemoteSessionTransition(id: "T06", from: .opening, event: .notifyAckTimedOut, to: .closing, closeReason: .notifyAckTimeout, thresholdSource: "合同 V2 §8.3：通知 ACK 保持独立批准的配置期限"),
        RemoteSessionTransition(id: "T07", from: .opening, event: .manualCloseRequested, to: .closing, closeReason: .manualKill, thresholdSource: "合同 V2 §十：人工 kill 冷却 5 分钟"),
        RemoteSessionTransition(id: "T08", from: .opening, event: .transportFailedDuringOpening, to: .opening, thresholdSource: "合同 V2 §十：恢复退避第 1 次 3 秒、第 2 次 10 秒、第 3 次 30 秒、第 4 次及以后 60 秒"),
        RemoteSessionTransition(id: "T09", from: .opening, event: .reconnectAttemptsExhausted, to: .closing, closeReason: .openFailed, thresholdSource: "合同 V2 §十：同一目标 10 分钟内最多 3 次自动化恢复申请"),
        RemoteSessionTransition(id: "T10", from: .live, event: .rttFirstTimeout, to: .live, thresholdSource: "合同 V2 §十：RTT 第 1 次超时 DEGRADED，暂停普通输入"),
        RemoteSessionTransition(id: "T11", from: .live, event: .rttSecondTimeout, to: .live, thresholdSource: "合同 V2 §十：RTT 连续 2 次超时 SUSPECT，拒绝普通输入"),
        RemoteSessionTransition(id: "T12", from: .live, event: .transportLostInLive, to: .opening, thresholdSource: "合同 V2 §十：恢复退避 3／10／30／60 秒；重连时 inputEpoch 递增，旧输入一律失效（合同 V2 §8.5）"),
        RemoteSessionTransition(id: "T13", from: .live, event: .idleTimedOut, to: .closing, closeReason: .idleTimeout, thresholdSource: "合同 V2 §十：普通空闲超时 120 秒（无有效租约保留时）"),
        RemoteSessionTransition(id: "T14", from: .live, event: .absoluteLimitReached, to: .closing, closeReason: .maxDuration, thresholdSource: "合同 V2 §十：绝对会话上限 30 分钟"),
        RemoteSessionTransition(id: "T15", from: .live, event: .leaseExpired, to: .closing, closeReason: .leaseExpired, thresholdSource: "合同 V2 §十：任务等待租约单次最长 10 分钟，续期频率 60 秒"),
        RemoteSessionTransition(id: "T16", from: .live, event: .manualKill, to: .closing, closeReason: .manualKill, thresholdSource: "合同 V2 §十：人工 kill 冷却 5 分钟"),
        RemoteSessionTransition(id: "T17", from: .live, event: .pongTimeoutsExceeded, to: .closing, closeReason: .healthPongTimeout, thresholdSource: "合同 V2 §十：Pong 等待期限 10 秒，连续超时关闭阈值 2 次"),
        RemoteSessionTransition(id: "T18", from: .live, event: .refreshFailuresExceeded, to: .closing, closeReason: .refreshFailed, thresholdSource: "合同 V2 §十：连续刷新失败关闭阈值 2 次，主动刷新验证期限 12 秒"),
        RemoteSessionTransition(id: "T19", from: .opening, event: .reconnectSucceededFirstFrameVerified, to: .live, thresholdSource: "合同 V2 §十：初始完整画面验证 15 秒；会话恢复时不重放未确认操作"),
        RemoteSessionTransition(id: "T20", from: .closing, event: .cleanupCompleted, to: .idle, thresholdSource: "合同 V2 §8.1：8 步关闭顺序完成；关闭清理等待 5 秒初始上限"),
        RemoteSessionTransition(id: "T21", from: .closing, event: .cleanupTimedOut, to: .idle, thresholdSource: "合同 V2 §十：关闭清理等待 5 秒初始上限；超时后强制关闭并审计"),
        RemoteSessionTransition(id: "T22", from: .live, event: .leaseRenewed, to: .live, thresholdSource: "合同 V2 §十：租约建议续期频率 60 秒，单次最长 10 分钟"),
        RemoteSessionTransition(id: "T23", from: .live, event: .desktopHealthDead, to: .closing, closeReason: .healthRTTTimeout, thresholdSource: "合同 V2 §十：RTT 连续 3 次及以上且死亡门已获启用资格时 DEAD；本包死亡门保持关闭，见 REPORT §二注记"),
        RemoteSessionTransition(id: "T24", from: .live, event: .authorizationRevoked, to: .closing, closeReason: nil, thresholdSource: "候选值、待 P47／真机阶段定稿：权限撤销时关闭会话；关闭原因以审计登记 authorization-failed（输入门原因码，合同 V2 §4.5），不在合同 V2 15 项关闭原因枚举内，本包不擅自扩枚举"),
    ]

    /// 表驱动迁移：无对应表项的事件返回 nil（非法迁移，不静默改写状态）。
    public static func transition(from state: RemoteSessionState, on event: RemoteSessionEvent) -> RemoteSessionTransition? {
        transitions.first { $0.from == state && $0.event == event }
    }
}

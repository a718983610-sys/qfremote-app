// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 断线重连与租约策略。全部数值出处见各常量注释：
/// 合同 V2 §十期限表有规定的从合同；无规定的标「候选值、待 P47／真机阶段定稿」。
public enum ReconnectPolicy {
    /// 恢复退避：合同 V2 §十——第 1 次 3 秒、第 2 次 10 秒、第 3 次 30 秒、第 4 次及以后 60 秒。
    public static let backoffSeconds: [TimeInterval] = [3, 10, 30, 60]
    /// 同一目标 10 分钟内最多 3 次自动化恢复申请：合同 V2 §十。
    public static let maxAutomatedRecoveryApplicationsPer10Minutes = 3
    public static let automatedRecoveryWindowSeconds: TimeInterval = 600
    /// 人工 kill 冷却：合同 V2 §十，5 分钟。
    public static let manualKillCoolingSeconds: TimeInterval = 300
    /// 任务等待租约单次最长：合同 V2 §十，10 分钟。
    public static let leaseMaxSeconds: TimeInterval = 600
    /// 租约建议续期频率：合同 V2 §十，60 秒。
    public static let leaseRenewIntervalSeconds: TimeInterval = 60
    /// 普通空闲超时：合同 V2 §十，120 秒。
    public static let idleTimeoutSeconds: TimeInterval = 120
    /// 绝对会话上限：合同 V2 §十，30 分钟。
    public static let absoluteSessionLimitSeconds: TimeInterval = 1800
    /// ACK 完成后的全部连接阶段硬上限：合同 V2 §十，90 秒（自 ACK 完成时起算，与通知 ACK 期限独立）。
    public static let postAckConnectHardLimitSeconds: TimeInterval = 90
    /// 初始完整画面验证：合同 V2 §十，15 秒。
    public static let initialFullFrameVerificationSeconds: TimeInterval = 15
    /// 关闭清理等待初始上限：合同 V2 §十，5 秒。
    public static let closeCleanupWaitCapSeconds: TimeInterval = 5
    /// 同一会话内两次刷新失败之间最短退避：合同 V2 §十，3 秒。
    public static let refreshFailureBackoffSeconds: TimeInterval = 3
    /// 正常缓存画面最大新鲜度：合同 V2 §十，30 秒。
    public static let cachedFrameMaxFreshnessSeconds: TimeInterval = 30
    /// 主动刷新验证期限：合同 V2 §十，12 秒。
    public static let refreshVerificationSeconds: TimeInterval = 12

    /// 第 n 次重连尝试（n 从 1 计）的退避秒数；超过表长后固定 60 秒。
    public static func backoff(forAttempt attempt: Int) -> TimeInterval {
        guard attempt >= 1 else { return backoffSeconds[0] }
        if attempt <= backoffSeconds.count { return backoffSeconds[attempt - 1] }
        return backoffSeconds[backoffSeconds.count - 1]
    }

    /// 在 10 分钟窗口内已用 applicationsUsed 次自动化恢复申请时，是否还允许下一次申请。
    public static func allowsAnotherRecoveryApplication(applicationsUsed: Int) -> Bool {
        applicationsUsed < maxAutomatedRecoveryApplicationsPer10Minutes
    }
}

/// 心跳与 RTT 探针配置。数值出处：合同 V2 §十期限表。
public enum HeartbeatConfiguration {
    /// 桌面 RTT 探针间隔：10 秒。
    public static let rttProbeIntervalSeconds: TimeInterval = 10
    /// 单次 RTT 应答期限：8 秒。
    public static let rttReplyDeadlineSeconds: TimeInterval = 8
    /// RTT 未决记录上限：最多 1 个有效在途探针。
    public static let maxInFlightProbes = 1
    /// WebSocket Ping 间隔：15 秒。
    public static let wsPingIntervalSeconds: TimeInterval = 15
    /// Pong 等待期限：10 秒。
    public static let pongWaitSeconds: TimeInterval = 10
    /// Pong 连续超时关闭阈值：2 次。
    public static let pongConsecutiveTimeoutCloseThreshold = 2
    /// 控制通道协议探针节奏：保留现有 29 秒。
    public static let controlChannelProbeIntervalSeconds: TimeInterval = 29
}

/// 传输健康（RTT 探针归约结果）。取值与合同 V2 §3.2 传输健康归约对应。
public enum TransportHealth: String, Equatable {
    case healthy
    case degraded
    case suspect
    case dead
    case unknown
}

/// RTT 探针追踪器（纯值模型，不触真实网络）。
/// 归约规则（合同 V2 §十）：第 1 次超时 DEGRADED（暂停普通输入）；
/// 连续 2 次超时 SUSPECT（拒绝普通输入）；
/// 连续 3 次及以上且死亡门关闭时 SUSPECT（拒绝，允许有限健康诊断），
/// 死亡门已获启用资格时 DEAD（拒绝并关闭）。
/// 本包死亡门保持关闭（启用资格须 staging 协议确认＋授权，U-7 OPEN，未授予），
/// 故 3 次及以上超时在本包内恒为 SUSPECT，不会经由本追踪器走向 DEAD。
public struct HeartbeatTracker {
    public private(set) var consecutiveRTTTimeouts = 0
    public private(set) var consecutivePongTimeouts = 0
    public private(set) var inFlightProbeStartedAt: Date?
    public private(set) var health: TransportHealth = .healthy

    public init() {}

    public var hasInFlightProbe: Bool { inFlightProbeStartedAt != nil }

    /// 发起一次探针。已有在途探针时返回 false（上限 1 个，不并行发第二枚）。
    public mutating func startProbe(at now: Date) -> Bool {
        guard inFlightProbeStartedAt == nil else { return false }
        inFlightProbeStartedAt = now
        return true
    }

    /// 收到属于当前会话的有效探针应答：清零连续超时，恢复 healthy。
    public mutating func recordRTTReply() {
        inFlightProbeStartedAt = nil
        consecutiveRTTTimeouts = 0
        health = .healthy
    }

    /// 一次探针超时：按连续次数归约健康。
    /// - Parameter deathGateEnabled: 死亡门启用资格。本包恒传 false（未获启用资格）。
    public mutating func recordRTTTimeout(deathGateEnabled: Bool = false) {
        inFlightProbeStartedAt = nil
        consecutiveRTTTimeouts += 1
        switch consecutiveRTTTimeouts {
        case 1:
            health = .degraded
        case 2:
            health = .suspect
        default:
            health = deathGateEnabled ? .dead : .suspect
        }
    }

    /// 一次 Pong 超时。返回 true 表示达到关闭阈值（连续 2 次），调用方据此走 T17 关闭。
    public mutating func recordPongTimeout() -> Bool {
        consecutivePongTimeouts += 1
        return consecutivePongTimeouts >= HeartbeatConfiguration.pongConsecutiveTimeoutCloseThreshold
    }

    public mutating func recordPongReply() {
        consecutivePongTimeouts = 0
    }
}

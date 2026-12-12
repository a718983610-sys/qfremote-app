// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation
import QFRemoteAppleCore

/// 输入门检查上下文（合同 V2 §4.5 共同检查入口的输入）。
public struct RemoteInputGateContext {
    public let sessionId: String
    public let generation: Int?
    public let inputEpoch: Int
    public let isCurrentSession: Bool
    public let isAuthorized: Bool
    public let isWithinDeadline: Bool
    public let transportHealth: TransportHealth
    public let desktopHealthy: Bool
    public let isInputLocked: Bool
    public let isInputLockUnknown: Bool
    public let isScreenStateTrusted: Bool
    public let isClosing: Bool

    public init(sessionId: String, generation: Int?, inputEpoch: Int, isCurrentSession: Bool, isAuthorized: Bool, isWithinDeadline: Bool, transportHealth: TransportHealth, desktopHealthy: Bool, isInputLocked: Bool, isInputLockUnknown: Bool, isScreenStateTrusted: Bool, isClosing: Bool) {
        self.sessionId = sessionId; self.generation = generation; self.inputEpoch = inputEpoch
        self.isCurrentSession = isCurrentSession; self.isAuthorized = isAuthorized
        self.isWithinDeadline = isWithinDeadline; self.transportHealth = transportHealth
        self.desktopHealthy = desktopHealthy; self.isInputLocked = isInputLocked
        self.isInputLockUnknown = isInputLockUnknown; self.isScreenStateTrusted = isScreenStateTrusted
        self.isClosing = isClosing
    }
}

/// 输入门检查结论。
public enum InputGateDecision: Equatable {
    case allowed
    case denied(InputGateDenialReason)
}

/// 远控会话骨架。会话状态机是本模块唯一的会话状态；
/// 不绕过核心层自建第二套账号会话状态（账号会话只读引用核心层 AccountSession）。
/// 骨架候选、未经编译验证：本类只实现状态迁移、输入门检查与重连记账，
/// 真实网络、真实解码与真实渲染接线在 P47／真机阶段完成。
public final class RemoteSession {
    public private(set) var state: RemoteSessionState = .idle
    public private(set) var reconnectPhase: ReconnectPhase = .none
    public private(set) var reconnectAttempt = 0
    public private(set) var automatedRecoveryApplicationsUsed = 0
    public private(set) var inputEpoch = 0
    public private(set) var closeReason: RemoteSessionCloseReason?
    /// 会话恢复时丢弃的未确认输入计数（不重放未确认操作，合同 V2 §8.5／§十七）。
    public private(set) var unconfirmedInputsDropped = 0
    /// 尚未确认的输入事件（仅记数与身份，不在恢复时重放）。
    public private(set) var pendingUnconfirmedInputs: [RemoteInputEvent] = []

    public let sessionId: String
    public private(set) var generation: Int
    public let channel: SignalingChannelProtocol
    public private(set) var heartbeat = HeartbeatTracker()

    public init(channel: SignalingChannelProtocol) {
        self.channel = channel
        self.sessionId = RemoteSession.makeSessionId()
        self.generation = 1
    }

    /// 会话身份：`sess_` ＋ 16 位十六进制随机串（合同 V2 §一）。
    public static func makeSessionId() -> String {
        let hex = (0..<8).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        return "sess_" + hex
    }

    /// 开会话。只接受核心层已认证的账号会话（见 CoreSessionAdapter）；
    /// 账号未认证或设备名额被拒时留在 idle，不建第二套会话状态。
    @discardableResult
    public func open(account: AccountSession, quotaDecision: BindingDecision, at now: Date) -> Bool {
        guard state == .idle else { return false }
        switch account.evaluated(at: now) {
        case .authenticated:
            break
        default:
            handle(event: .openRefusedAuth)
            return false
        }
        switch quotaDecision {
        case .allowed:
            break
        case .denied:
            handle(event: .openRefusedQuota)
            return false
        }
        handle(event: .openRequested)
        return state == .opening
    }

    /// 状态机驱动：按全表迁移；非法迁移返回 false 且不改状态。
    @discardableResult
    public func handle(event: RemoteSessionEvent) -> Bool {
        guard let transition = RemoteSessionStateMachine.transition(from: state, on: event) else {
            return false
        }
        apply(transition: transition, event: event)
        return true
    }

    private func apply(transition: RemoteSessionTransition, event: RemoteSessionEvent) {
        switch event {
        case .transportFailedDuringOpening, .transportLostInLive:
            reconnectPhase = .scheduled
            reconnectAttempt += 1
            automatedRecoveryApplicationsUsed += 1
            inputEpoch += 1
            dropUnconfirmedInputs()
        case .reconnectSucceededFirstFrameVerified:
            reconnectPhase = .none
            reconnectAttempt = 0
        case .manualCloseRequested, .manualKill:
            reconnectPhase = .none
        default:
            break
        }
        if transition.to == .closing {
            closeReason = transition.closeReason
            inputEpoch += 1
            dropUnconfirmedInputs()
        }
        if transition.to == .idle {
            reconnectPhase = .none
            reconnectAttempt = 0
            closeReason = nil
        }
        state = transition.to
    }

    /// 会话恢复时输入不重放未确认操作：丢弃并记数（合同 V2 §8.5）。
    private func dropUnconfirmedInputs() {
        unconfirmedInputsDropped += pendingUnconfirmedInputs.count
        pendingUnconfirmedInputs.removeAll()
    }

    /// 记录一次已发送待确认的输入（仅记账，不作为重放依据）。
    public func recordUnconfirmedInput(_ input: RemoteInputEvent) {
        pendingUnconfirmedInputs.append(input)
    }

    /// 输入门共同检查入口（合同 V2 §4.5）。按合同检查顺序逐项判定，
    /// 首项失败即拒绝并返回对应原因码，不用笼统原因代替。
    public func gateInput(context: RemoteInputGateContext) -> InputGateDecision {
        if !context.isCurrentSession { return .denied(.sessionReplaced) }
        if context.generation != generation { return .denied(.generationMismatch) }
        if context.inputEpoch != inputEpoch { return .denied(.inputEpochMismatch) }
        if !context.isAuthorized { return .denied(.authorizationFailed) }
        if !context.isWithinDeadline { return .denied(.sessionDeadlineExceeded) }
        switch context.transportHealth {
        case .dead, .suspect, .degraded, .unknown:
            return .denied(.transportUnhealthy)
        case .healthy:
            break
        }
        if !context.desktopHealthy { return .denied(.desktopUnhealthy) }
        if context.isInputLocked { return .denied(.inputLocked) }
        if context.isInputLockUnknown { return .denied(.inputLockUnknown) }
        if !context.isScreenStateTrusted { return .denied(.screenStateUntrusted) }
        if context.isClosing { return .denied(.sessionClosing) }
        return .allowed
    }

    /// 关闭会话：走 closing → idle（T20／T21），清理记账由调用方按合同 V2 §8.1 八步执行。
    public func close(reason: RemoteSessionCloseReason) {
        closeReason = reason
        if state != .closing {
            state = .closing
            inputEpoch += 1
            dropUnconfirmedInputs()
        }
    }
}

// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 会话关闭原因。取值与共享合同 V2 §十关闭原因枚举逐项对应（合同原文共 15 项）。
public enum RemoteSessionCloseReason: String, Equatable, CaseIterable {
    case healthRTTTimeout = "health-rtt-timeout"
    case healthPongTimeout = "health-pong-timeout"
    case relayClosed = "relay-closed"
    case refreshFailed = "refresh-failed"
    case idleTimeout = "idle-timeout"
    case maxDuration = "max-duration"
    case leaseExpired = "lease-expired"
    case openFailed = "open-failed"
    case openTimeout = "open-timeout"
    case notifyAckTimeout = "notify-ack-timeout"
    case manualKill = "manual-kill"
    case bridgeDisabled = "bridge-disabled"
    case bridgeStop = "bridge-stop"
    case inputCancelled = "input-cancelled"
    case configInvalid = "config-invalid"
}

/// 输入门拒绝原因。取值与共享合同 V2 §4.5 失败原因码逐项对应（合同原文共 11 项）。
/// 拒绝时必须返回其中一项机器可读原因码，不得用笼统的 `input-rejected` 代替。
public enum InputGateDenialReason: String, Equatable, CaseIterable {
    case sessionReplaced = "session-replaced"
    case generationMismatch = "generation-mismatch"
    case inputEpochMismatch = "input-epoch-mismatch"
    case authorizationFailed = "authorization-failed"
    case sessionDeadlineExceeded = "session-deadline-exceeded"
    case transportUnhealthy = "transport-unhealthy"
    case desktopUnhealthy = "desktop-unhealthy"
    case inputLocked = "input-locked"
    case inputLockUnknown = "input-lock-unknown"
    case screenStateUntrusted = "screen-state-untrusted"
    case sessionClosing = "session-closing"
}

/// 远控会话错误（本地候选错误，不冒充服务端错误码）。
public enum RemoteSessionError: Error, Equatable {
    case accountNotAuthorized
    case deviceQuotaDenied(String)
    case sessionNotOpen
    case transportUnavailable
    case decodeUnavailable
    case renderUnavailable
    case inputMappingUnsupported(String)
}

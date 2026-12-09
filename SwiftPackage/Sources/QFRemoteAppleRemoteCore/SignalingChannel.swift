// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选源码，未经编译验证；不代表可编译通过，不代表真机行为。

import Foundation

/// 信令通道抽象。接口命名与状态语义以共享合同 V2 §一为准对齐
/// （sessionId／generation／inputEpoch 三字段；只读引用合同，不改合同）。
/// 真实传输接线（WebSocket／NWConnection）在 P47／真机阶段完成；
/// 本文件只定义抽象与合成桩，不冒充已接线。
public protocol SignalingChannelProtocol: AnyObject {
    /// 会话身份：`sess_` ＋ 16 位十六进制随机串（合同 V2 §一）。
    var sessionId: String { get }
    /// KVM 绑定代次：正整数或 null（未绑定前）；绑定后不可变化（合同 V2 §一）。
    var generation: Int? { get }
    /// 输入纪元：队列清理与会话关闭时递增，旧输入一律失效（合同 V2 §8.5）。
    var inputEpoch: Int { get }
    var onMessage: ((Data) -> Void)? { get set }
    var onClosed: ((RemoteSessionCloseReason) -> Void)? { get set }
    func connect() async throws
    func disconnect()
    func send(_ data: Data) async throws
}

/// 合成信令通道：内存回环桩，仅供 W4 合成自测使用。
/// 不连接任何真实设备、真实桥服务或真实账号。
public final class SyntheticSignalingChannel: SignalingChannelProtocol {
    public let sessionId: String
    public private(set) var generation: Int?
    public private(set) var inputEpoch: Int = 0
    public var onMessage: ((Data) -> Void)?
    public var onClosed: ((RemoteSessionCloseReason) -> Void)?
    public private(set) var sentMessages: [Data] = []
    public private(set) var isConnected = false
    /// 桩开关：为真时 connect 抛错（用于自测 opening 失败分支）。
    public var failNextConnect = false

    public init(sessionId: String) {
        self.sessionId = sessionId
    }

    public func connect() async throws {
        if failNextConnect {
            failNextConnect = false
            throw RemoteSessionError.transportUnavailable
        }
        isConnected = true
        generation = 1
    }

    public func disconnect() {
        isConnected = false
        onClosed?(.bridgeStop)
    }

    public func send(_ data: Data) async throws {
        guard isConnected else { throw RemoteSessionError.transportUnavailable }
        sentMessages.append(data)
        onMessage?(data)
    }

    /// 桩方法：模拟对端关闭（自测用）。
    public func simulateRemoteClose(reason: RemoteSessionCloseReason) {
        isConnected = false
        onClosed?(reason)
    }

    /// 桩方法：模拟输入纪元递增（队列清理／会话关闭语义，自测用）。
    public func bumpInputEpoch() {
        inputEpoch += 1
    }
}

/// 合同信令通道骨架：真实传输的接口占位。
/// 骨架候选、未经编译验证：本类只保留接口形状与未接线标记，
/// 不实现任何真实连接；真实接线在 P47／真机阶段完成。
public final class ContractSignalingChannel: SignalingChannelProtocol {
    public let sessionId: String
    public private(set) var generation: Int?
    public private(set) var inputEpoch: Int = 0
    public var onMessage: ((Data) -> Void)?
    public var onClosed: ((RemoteSessionCloseReason) -> Void)?

    public init(sessionId: String) {
        self.sessionId = sessionId
    }

    public func connect() async throws {
        // 未接线：真实传输（URLSessionWebSocketTask／NWConnection）在 P47／真机阶段完成。
        throw RemoteSessionError.transportUnavailable
    }

    public func disconnect() {
        onClosed?(.bridgeStop)
    }

    public func send(_ data: Data) async throws {
        // 未接线：见 connect() 注记。
        throw RemoteSessionError.transportUnavailable
    }
}

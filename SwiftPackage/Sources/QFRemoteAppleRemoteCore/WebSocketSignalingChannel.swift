// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实 WebSocket 信令通道：URLSessionWebSocketTask。
// 合同 V2 §五／§六：WebSocket 为真实传输；Ping 间隔 15 秒、单次升级 10 秒。
// 本类只实现传输本身；消息内容（sessionId／generation／inputEpoch 语义）
// 由调用方按合同组装，不在本类内编造。
// 与 ContractSignalingChannel 的区别：骨架未接线（connect／send 恒抛错）；
// 本类真实连接、发送、接收、Ping、关闭。

import Foundation

/// 真实 WebSocket 信令通道。
public final class WebSocketSignalingChannel: SignalingChannelProtocol {
    public let sessionId: String
    public private(set) var generation: Int?
    public private(set) var inputEpoch: Int = 0
    public var onMessage: ((Data) -> Void)?
    public var onClosed: ((RemoteSessionCloseReason) -> Void)?
    public private(set) var isConnected = false
    /// Ping 间隔（秒）：合同 V2 原裁决 §5.2 为 15 秒；测试内可缩短验证机制。
    public static let pingIntervalSeconds: TimeInterval = 15
    /// 单次 WebSocket 升级超时（秒）：合同 V2 原裁决 §8.1 为 10 秒。
    public static let upgradeTimeoutSeconds: TimeInterval = 10

    private let url: URL
    private let session: URLSession
    private var task: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var pingTimer: DispatchSourceTimer?
    private let pingInterval: TimeInterval

    public init(sessionId: String, url: URL, pingIntervalSeconds: TimeInterval = WebSocketSignalingChannel.pingIntervalSeconds) {
        self.sessionId = sessionId
        self.url = url
        self.pingInterval = pingIntervalSeconds
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = WebSocketSignalingChannel.upgradeTimeoutSeconds
        self.session = URLSession(configuration: config)
    }

    public func connect() async throws {
        let task = session.webSocketTask(with: url)
        self.task = task
        task.resume()
        do {
            // sendPing 只有带 pongReceiveHandler 的回调版（无 async 无参版），用 continuation 桥成 async，语义不变：ping 失败即连接失败。
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                task.sendPing { error in
                    if let error = error {
                        continuation.resume(throwing: error)
                    } else {
                        continuation.resume()
                    }
                }
            }
        } catch {
            task.cancel(with: .normalClosure, reason: nil)
            self.task = nil
            throw error
        }
        isConnected = true
        generation = 1
        startReceiveLoop()
        startPingTimer()
    }

    public func disconnect() {
        pingTimer?.cancel()
        pingTimer = nil
        receiveTask?.cancel()
        receiveTask = nil
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        if isConnected {
            isConnected = false
            onClosed?(.bridgeStop)
        }
    }

    public func send(_ data: Data) async throws {
        guard let task = task, isConnected else { throw RemoteSessionError.transportUnavailable }
        try await task.send(.data(data))
    }

    private func startReceiveLoop() {
        receiveTask = Task { [weak self] in
            guard let self = self, let task = self.task else { return }
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    switch message {
                    case .data(let data):
                        self.onMessage?(data)
                    case .string(let text):
                        self.onMessage?(Data(text.utf8))
                    @unknown default:
                        break
                    }
                } catch {
                    if self.isConnected {
                        self.isConnected = false
                        self.onClosed?(.relayClosed)
                    }
                    return
                }
            }
        }
    }

    private func startPingTimer() {
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + pingInterval, repeating: pingInterval)
        timer.setEventHandler { [weak self] in
            guard let self = self, let task = self.task, self.isConnected else { return }
            task.sendPing { _ in }
        }
        timer.resume()
        pingTimer = timer
    }
}

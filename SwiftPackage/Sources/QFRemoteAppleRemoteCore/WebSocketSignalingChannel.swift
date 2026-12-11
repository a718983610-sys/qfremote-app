// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实 WebSocket 信令通道：URLSessionWebSocketTask。
// 合同 V2 §五／§六：WebSocket 为真实传输；Ping 间隔 15 秒、单次升级 10 秒。
// 本类只实现传输本身；消息内容（sessionId／generation／inputEpoch 语义）
// 由调用方按合同组装，不在本类内编造。
// 与 ContractSignalingChannel 的区别：骨架未接线（connect／send 恒抛错）；
// 本类真实连接、发送、接收、Ping、关闭。
//
// D03 限定加固（QFR-300-P47-IMPLEMENTATION-AUTH-20261211-001／Q1）：
// - 连接状态（isConnected／generation）与内部代次（epoch）统一经 NSLock 读写，
//   旧 receiveTask 与 Ping 计时器只认自己那一代，代次不符时不得改状态、不得投递消息、
//   不得触发 onClosed；disconnect 幂等，多次调用只触发一次 onClosed。
// - 公开 generation 语义不变：连接后为 1、断开后为 nil（合同 V2 §一“绑定后不可变化”）；
//   代次隔离用内部 epoch 计数器实现，不改公开 generation。
// - Ping 间隔 15 秒、升级超时 10 秒正式合同不变；Ping 失败视为传输已断，按当前代次关闭一次。

import Foundation

/// 真实 WebSocket 信令通道。
public final class WebSocketSignalingChannel: SignalingChannelProtocol {
    public let sessionId: String
    public var generation: Int? { locked { _generation } }
    public private(set) var inputEpoch: Int = 0
    public var onMessage: ((Data) -> Void)?
    public var onClosed: ((RemoteSessionCloseReason) -> Void)?
    public var isConnected: Bool { locked { _isConnected } }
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
    /// 连接状态锁：isConnected／generation／epoch 与传输任务的跨线程读写统一经此锁。
    /// 锁内只做状态赋值与任务取消，不跨 await、不调回调，不会与计时器／接收任务互锁。
    private let stateLock = NSLock()
    private var _isConnected = false
    private var _generation: Int?
    /// 内部连接代次：每次 connect 递增；只用于隔离旧任务，不对外暴露。
    private var _epoch = 0

    public init(sessionId: String, url: URL, pingIntervalSeconds: TimeInterval = WebSocketSignalingChannel.pingIntervalSeconds) {
        self.sessionId = sessionId
        self.url = url
        self.pingInterval = pingIntervalSeconds
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = WebSocketSignalingChannel.upgradeTimeoutSeconds
        self.session = URLSession(configuration: config)
    }

    private func locked<T>(_ body: () -> T) -> T {
        stateLock.lock()
        defer { stateLock.unlock() }
        return body()
    }

    public func connect() async throws {
        // 重连先断开旧连接：旧 receiveTask 与 Ping 计时器随旧代次一并失效，不污染新连接。
        // 未连接时 disconnect() 为空操作，不触发 onClosed。
        disconnect()
        let task = session.webSocketTask(with: url)
        locked { self.task = task }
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
            locked { if self.task === task { self.task = nil } }
            throw error
        }
        let epoch = locked { () -> Int in
            _epoch += 1
            _isConnected = true
            _generation = 1
            return _epoch
        }
        startReceiveLoop(task: task, epoch: epoch)
        startPingTimer(task: task, epoch: epoch)
    }

    public func disconnect() {
        // 幂等：只有本次调用实际把“已连接”翻成“未连接”时才触发一次 onClosed。
        let wasConnected = locked { () -> Bool in
            let was = _isConnected
            _isConnected = false
            _generation = nil
            pingTimer?.cancel()
            pingTimer = nil
            receiveTask?.cancel()
            receiveTask = nil
            task?.cancel(with: .normalClosure, reason: nil)
            task = nil
            return was
        }
        if wasConnected {
            onClosed?(.bridgeStop)
        }
    }

    public func send(_ data: Data) async throws {
        let current = locked { task }
        guard let task = current, isConnected else { throw RemoteSessionError.transportUnavailable }
        try await task.send(.data(data))
    }

    /// 只有指定代次仍是当前代次且连接仍在时才关闭：原子地把 isConnected 置 false、
    /// 取消本代次的传输任务与计时器；返回是否由本次调用实际执行了关闭。
    /// 旧代次的 receiveTask／Ping 计时器调用时返回 false，不改状态、不触发 onClosed。
    private func closeIfCurrentEpoch(_ epoch: Int) -> Bool {
        locked { () -> Bool in
            guard _epoch == epoch, _isConnected else { return false }
            _isConnected = false
            _generation = nil
            pingTimer?.cancel()
            pingTimer = nil
            receiveTask?.cancel()
            receiveTask = nil
            task?.cancel(with: .normalClosure, reason: nil)
            task = nil
            return true
        }
    }

    private func startReceiveLoop(task: URLSessionWebSocketTask, epoch: Int) {
        receiveTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    guard let self = self else { return }
                    // 只有当前代次的任务才投递消息；旧代次直接退出，不污染新连接。
                    guard self.locked({ self._epoch == epoch }) else { return }
                    switch message {
                    case .data(let data):
                        self.onMessage?(data)
                    case .string(let text):
                        self.onMessage?(Data(text.utf8))
                    @unknown default:
                        break
                    }
                } catch {
                    guard let self = self else { return }
                    if self.closeIfCurrentEpoch(epoch) {
                        self.onClosed?(.relayClosed)
                    }
                    return
                }
            }
        }
    }

    private func startPingTimer(task: URLSessionWebSocketTask, epoch: Int) {
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + pingInterval, repeating: pingInterval)
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            guard self.locked({ self._epoch == epoch && self._isConnected }) else { return }
            task.sendPing { [weak self] error in
                guard let self = self else { return }
                // Ping 失败即传输已断：按当前代次关闭一次，receive 循环不再重复触发。
                if error != nil, self.closeIfCurrentEpoch(epoch) {
                    self.onClosed?(.relayClosed)
                }
            }
        }
        timer.resume()
        pingTimer = timer
    }
}

// P47 真实接线（2026-12-10）
// QFR-P47-IPHONE-REAL-WIRING-20261210 · iPhone 远控核心真实接线
// 真实信令测试：URLSessionWebSocketTask 真实连接本地 WebSocket 回显服务器
// （NWListener＋RFC 6455 握手／帧解析，仅测试用，不用于生产）。
// 全部在真实传输上执行，非内存回环桩。

import XCTest
import Network
import CryptoKit
@testable import QFRemoteAppleRemoteCore

/// 最小本地 WebSocket 回显服务器（仅测试用）。
final class LocalWebSocketEchoServer {
    private var listener: NWListener?
    private var connections: [WebSocketEchoConnection] = []
    private(set) var port: UInt16 = 0
    private let queue = DispatchQueue(label: "p47-ws-echo-server")
    private let queueKey = DispatchSpecificKey<Void>()

    init() {
        queue.setSpecific(key: queueKey, value: ())
    }

    func start() throws {
        let parameters = NWParameters.tcp
        let listener = try NWListener(using: parameters, on: .any)
        self.listener = listener
        let ready = DispatchSemaphore(value: 0)
        var startError: Error?
        listener.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.port = listener.port?.rawValue ?? 0
                ready.signal()
            case .failed(let error):
                startError = error
                ready.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self = self else { return }
            let echoConnection = WebSocketEchoConnection(connection: connection, queue: self.queue)
            echoConnection.onTerminated = { [weak self] terminated in
                self?.connections.removeAll { $0 === terminated }
            }
            self.connections.append(echoConnection)
            echoConnection.start()
        }
        listener.start(queue: queue)
        let result = ready.wait(timeout: .now() + 10)
        if result == .timedOut {
            throw RemoteSessionError.transportUnavailable
        }
        if let startError = startError {
            throw startError
        }
        guard port != 0 else {
            throw RemoteSessionError.transportUnavailable
        }
    }

    func stop() {
        // 全部连接状态变更统一走 server 串行队列：listener、新连接加入、终止移除、stop
        // 都在同一边界内，消除测试线程与 server 回调之间的跨队列数据竞争。
        // 已在该队列上时直接执行，避免 queue.sync 自死锁。
        if DispatchQueue.getSpecific(key: queueKey) != nil {
            stopOnQueue()
        } else {
            queue.sync { stopOnQueue() }
        }
    }

    private func stopOnQueue() {
        listener?.cancel()
        listener = nil
        let current = connections
        connections.removeAll()
        for connection in current {
            connection.cancel()
        }
    }

    /// 服务端实际收到的 Ping 总数（建立连接时的首次 Ping 与周期 Ping 都计入；仅测试断言用）。
    /// 在 server 串行队列上读取，避免跨线程读连接计数。
    func totalPingCount() -> Int {
        if DispatchQueue.getSpecific(key: queueKey) != nil {
            return connections.reduce(0) { $0 + $1.pingReceivedCount }
        }
        return queue.sync { connections.reduce(0) { $0 + $1.pingReceivedCount } }
    }
}

/// 单条回显连接：握手＋帧解析＋回显／Ping-Pong／关闭。
final class WebSocketEchoConnection {
    let connection: NWConnection
    var onTerminated: ((WebSocketEchoConnection) -> Void)?
    private let queue: DispatchQueue
    private var handshakeBuffer = Data()
    private var frameParser = WebSocketFrameParser()
    private var handshook = false
    /// 服务端实际收到的 Ping 帧数（只在 server 串行队列上读写）。
    private(set) var pingReceivedCount = 0
    /// 服务端实际发出的 Pong 帧数（只在 server 串行队列上读写）。
    private(set) var pongSentCount = 0

    init(connection: NWConnection, queue: DispatchQueue) {
        self.connection = connection
        self.queue = queue
    }

    func start() {
        connection.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.receive()
            case .failed, .cancelled:
                self.onTerminated?(self)
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    func cancel() {
        connection.cancel()
    }

    private func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            if error != nil {
                self.connection.cancel()
                return
            }
            if let data = data, !data.isEmpty {
                if !self.handshook {
                    self.handshakeBuffer.append(data)
                    // 在原始字节上定位握手结束：帧剩余字节可能含非 UTF-8，
                    // 整段解码会失败、导致握手永远不完成；字节定位无此问题。
                    if let headerEnd = self.handshakeBuffer.range(of: Data("\r\n\r\n".utf8)) {
                        self.handshook = true
                        // 握手结束位置之后的剩余字节留给帧解析器，不得丢弃。
                        let leftover = self.handshakeBuffer[headerEnd.upperBound...]
                        let requestData = self.handshakeBuffer[..<headerEnd.upperBound]
                        self.handshakeBuffer.removeAll()
                        if !leftover.isEmpty {
                            self.frameParser.append(Data(leftover))
                        }
                        guard let request = String(data: requestData, encoding: .utf8) else {
                            self.connection.cancel()
                            return
                        }
                        self.sendHandshakeResponse(request: request)
                        if self.frameParser.bufferedByteCount > 0 {
                            self.processFrames()
                        }
                    }
                } else {
                    self.frameParser.append(data)
                    self.processFrames()
                }
            }
            if isComplete {
                self.connection.cancel()
                return
            }
            self.receive()
        }
    }

    private func sendHandshakeResponse(request: String) {
        let keyLine = request.components(separatedBy: "\r\n").first(where: { $0.lowercased().hasPrefix("sec-websocket-key:") })
        guard let keyLine = keyLine else {
            connection.cancel()
            return
        }
        let key = keyLine.dropFirst("sec-websocket-key:".count).trimmingCharacters(in: .whitespaces)
        let accept = Self.websocketAccept(for: String(key))
        let response = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in })
    }

    static func websocketAccept(for key: String) -> String {
        let guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        let digest = Insecure.SHA1.hash(data: Data((key + guid).utf8))
        return Data(digest).base64EncodedString()
    }

    /// 帧解析改走 WebSocketFrameParser：索引语义、掩码、扩展长度、非法长度均由解析器保证；
    /// 本函数只做“产出帧→处理帧”的循环，非法长度时关闭连接。
    private func processFrames() {
        while true {
            switch frameParser.nextFrame() {
            case .needMoreData:
                return
            case .invalidLength:
                connection.cancel()
                return
            case .frame(let frame):
                handleFrame(opcode: frame.opcode, payload: frame.payload)
            }
        }
    }

    private func handleFrame(opcode: UInt8, payload: Data) {
        switch opcode {
        case 1, 2:
            sendFrame(opcode: opcode, payload: payload)
        case 8:
            sendFrame(opcode: 8, payload: payload)
            connection.cancel()
        case 9:
            pingReceivedCount += 1
            sendFrame(opcode: 10, payload: payload)
            pongSentCount += 1
        default:
            break
        }
    }

    private func sendFrame(opcode: UInt8, payload: Data) {
        var header = Data()
        header.append(0x80 | opcode)
        if payload.count < 126 {
            header.append(UInt8(payload.count))
        } else if payload.count < 65536 {
            header.append(126)
            header.append(UInt8((payload.count >> 8) & 0xFF))
            header.append(UInt8(payload.count & 0xFF))
        } else {
            header.append(127)
            var length = UInt64(payload.count).bigEndian
            header.append(Data(bytes: &length, count: 8))
        }
        var frame = header
        frame.append(payload)
        connection.send(content: frame, completion: .contentProcessed { _ in })
    }
}

final class RealSignalingTests: XCTestCase {

    func testWebSocket_RoundTrip_Echo() throws {
        let server = LocalWebSocketEchoServer()
        try server.start()
        defer { server.stop() }
        let channel = WebSocketSignalingChannel(sessionId: "sess_p47_test", url: URL(string: "ws://127.0.0.1:\(server.port)/")!)
        defer { channel.disconnect() }
        var received: [Data] = []
        let allReceived = XCTestExpectation(description: "3 echoes in order")
        channel.onMessage = { data in
            DispatchQueue.main.async {
                received.append(data)
                if received.count == 3 { allReceived.fulfill() }
            }
        }
        let connected = XCTestExpectation(description: "connected")
        Task {
            do {
                try await channel.connect()
                connected.fulfill()
            } catch {
                XCTFail("connect failed: \(error)")
            }
        }
        wait(for: [connected], timeout: 10)
        // 连接失败时 wait 已记录失败，立即结束，不再执行依赖该连接的后续步骤。
        guard channel.isConnected else { return }
        var sendError: Error?
        let sendsDone = XCTestExpectation(description: "3 sends attempted")
        Task {
            do {
                try await channel.send(Data("hello-1".utf8))
                try await channel.send(Data("hello-2".utf8))
                try await channel.send(Data([0x00, 0x01, 0x02, 0x03]))
            } catch {
                // 发送错误不得用 try? 静默丢弃：如实记录下来。
                sendError = error
            }
            sendsDone.fulfill()
        }
        wait(for: [allReceived, sendsDone], timeout: 10)
        if let sendError = sendError {
            XCTFail("send failed: \(sendError)")
        }
        XCTAssertEqual(received.count, 3)
        // 整数组比较，不直接下标访问 received[2]：count 不足时不再越界。
        XCTAssertEqual(received, [Data("hello-1".utf8), Data("hello-2".utf8), Data([0x00, 0x01, 0x02, 0x03])])
    }

    func testWebSocket_ServerClose_InvokesOnClosed() throws {
        let server = LocalWebSocketEchoServer()
        try server.start()
        defer { server.stop() }
        let channel = WebSocketSignalingChannel(sessionId: "sess_p47_test", url: URL(string: "ws://127.0.0.1:\(server.port)/")!)
        defer { channel.disconnect() }
        let closed = XCTestExpectation(description: "onClosed after server close")
        channel.onClosed = { _ in
            DispatchQueue.main.async { closed.fulfill() }
        }
        let connected = XCTestExpectation(description: "connected")
        Task {
            do {
                try await channel.connect()
                connected.fulfill()
            } catch {
                XCTFail("connect failed: \(error)")
            }
        }
        wait(for: [connected], timeout: 10)
        // 连接失败时 wait 已记录失败，立即结束，不再对未建立的连接做关闭断言。
        guard channel.isConnected else { return }
        server.stop()
        wait(for: [closed], timeout: 10)
        XCTAssertFalse(channel.isConnected)
    }

    func testWebSocket_PingKeepsConnection() throws {
        let server = LocalWebSocketEchoServer()
        try server.start()
        defer { server.stop() }
        let channel = WebSocketSignalingChannel(sessionId: "sess_p47_test", url: URL(string: "ws://127.0.0.1:\(server.port)/")!, pingIntervalSeconds: 1)
        defer { channel.disconnect() }
        var received: [Data] = []
        let echoed = XCTestExpectation(description: "echo after ping interval")
        channel.onMessage = { data in
            DispatchQueue.main.async {
                received.append(data)
                echoed.fulfill()
            }
        }
        let connected = XCTestExpectation(description: "connected")
        Task {
            do {
                try await channel.connect()
                connected.fulfill()
            } catch {
                XCTFail("connect failed: \(error)")
            }
        }
        wait(for: [connected], timeout: 10)
        guard channel.isConnected else { return }
        // 区分建立连接时的首次 Ping 与建立连接后的周期 Ping：先记下连接完成时
        // 服务端已收到的 Ping 数（connect() 的 sendPing 握手已完成，计数已含该次），
        // 再等该计数增长——只证明首次握手 Ping 不能算 startPingTimer() 周期保活通过。
        let pingCountAtConnect = server.totalPingCount()
        XCTAssertGreaterThanOrEqual(pingCountAtConnect, 1, "connect() 应已完成首次 Ping 握手")
        let periodicPingObserved = XCTestExpectation(description: "periodic ping after connect")
        Task {
            // 异步轮询，不阻塞主线程上的 Ping 计时器（原 Thread.sleep 会冻住 .main 计时器）。
            let deadline = Date().addingTimeInterval(10)
            while Date() < deadline {
                if server.totalPingCount() > pingCountAtConnect {
                    periodicPingObserved.fulfill()
                    return
                }
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        wait(for: [periodicPingObserved], timeout: 10)
        XCTAssertGreaterThan(server.totalPingCount(), pingCountAtConnect, "周期 Ping 应在建立连接后继续触发")
        // 周期 Ping 之后连接须仍可用：发消息并等回显。
        var sendError: Error?
        let sendDone = XCTestExpectation(description: "after-ping send attempted")
        Task {
            do {
                try await channel.send(Data("after-ping".utf8))
            } catch {
                sendError = error
            }
            sendDone.fulfill()
        }
        wait(for: [echoed, sendDone], timeout: 10)
        if let sendError = sendError {
            XCTFail("send failed: \(sendError)")
        }
        XCTAssertEqual(received, [Data("after-ping".utf8)])
    }
}

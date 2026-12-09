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

    func start() throws {
        let parameters = NWParameters.tcp
        let listener = try NWListener(using: parameters, on: NWEndpoint.hostPort(host: "127.0.0.1", port: .any))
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
        listener?.cancel()
        listener = nil
        let current = connections
        connections.removeAll()
        for connection in current {
            connection.cancel()
        }
    }
}

/// 单条回显连接：握手＋帧解析＋回显／Ping-Pong／关闭。
final class WebSocketEchoConnection {
    let connection: NWConnection
    var onTerminated: ((WebSocketEchoConnection) -> Void)?
    private let queue: DispatchQueue
    private var handshakeBuffer = Data()
    private var frameBuffer = Data()
    private var handshook = false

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
                    if let request = String(data: self.handshakeBuffer, encoding: .utf8), request.contains("\r\n\r\n") {
                        self.handshook = true
                        self.sendHandshakeResponse(request: request)
                    }
                } else {
                    self.frameBuffer.append(data)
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

    private func processFrames() {
        while true {
            guard frameBuffer.count >= 2 else { return }
            let b0 = frameBuffer[0]
            let b1 = frameBuffer[1]
            let opcode = b0 & 0x0F
            let masked = (b1 & 0x80) != 0
            var payloadLength = Int(b1 & 0x7F)
            var headerLength = 2
            if payloadLength == 126 {
                guard frameBuffer.count >= 4 else { return }
                payloadLength = Int(frameBuffer[2]) << 8 | Int(frameBuffer[3])
                headerLength = 4
            } else if payloadLength == 127 {
                guard frameBuffer.count >= 10 else { return }
                var length: UInt64 = 0
                for i in 0..<8 {
                    length = (length << 8) | UInt64(frameBuffer[2 + i])
                }
                guard length <= UInt64(Int.max) else {
                    connection.cancel()
                    return
                }
                payloadLength = Int(length)
                headerLength = 10
            }
            var maskKey: [UInt8] = []
            if masked {
                guard frameBuffer.count >= headerLength + 4 else { return }
                maskKey = [frameBuffer[headerLength], frameBuffer[headerLength + 1], frameBuffer[headerLength + 2], frameBuffer[headerLength + 3]]
                headerLength += 4
            }
            guard frameBuffer.count >= headerLength + payloadLength else { return }
            var payload = [UInt8](frameBuffer[headerLength..<(headerLength + payloadLength)])
            if masked {
                for i in payload.indices {
                    payload[i] ^= maskKey[i % 4]
                }
            }
            frameBuffer.removeFirst(headerLength + payloadLength)
            handleFrame(opcode: opcode, payload: Data(payload))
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
            sendFrame(opcode: 10, payload: payload)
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
        XCTAssertTrue(channel.isConnected)
        Task {
            try? await channel.send(Data("hello-1".utf8))
            try? await channel.send(Data("hello-2".utf8))
            try? await channel.send(Data([0x00, 0x01, 0x02, 0x03]))
        }
        wait(for: [allReceived], timeout: 10)
        XCTAssertEqual(received.count, 3)
        XCTAssertEqual(received[0], Data("hello-1".utf8))
        XCTAssertEqual(received[1], Data("hello-2".utf8))
        XCTAssertEqual(received[2], Data([0x00, 0x01, 0x02, 0x03]))
        channel.disconnect()
    }

    func testWebSocket_ServerClose_InvokesOnClosed() throws {
        let server = LocalWebSocketEchoServer()
        try server.start()
        defer { server.stop() }
        let channel = WebSocketSignalingChannel(sessionId: "sess_p47_test", url: URL(string: "ws://127.0.0.1:\(server.port)/")!)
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
        server.stop()
        wait(for: [closed], timeout: 10)
        XCTAssertFalse(channel.isConnected)
    }

    func testWebSocket_PingKeepsConnection() throws {
        let server = LocalWebSocketEchoServer()
        try server.start()
        defer { server.stop() }
        let channel = WebSocketSignalingChannel(sessionId: "sess_p47_test", url: URL(string: "ws://127.0.0.1:\(server.port)/")!, pingIntervalSeconds: 1)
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
        // 等过至少一个 Ping 周期（1 秒），再发消息：连接须仍可用。
        Thread.sleep(forTimeInterval: 1.5)
        Task {
            try? await channel.send(Data("after-ping".utf8))
        }
        wait(for: [echoed], timeout: 10)
        XCTAssertEqual(received, [Data("after-ping".utf8)])
        channel.disconnect()
    }
}

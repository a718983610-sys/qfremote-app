// P47 D03 · WebSocket 帧解析器（仅测试用回显服务器使用）
// QFR-300-P47-IMPLEMENTATION-AUTH-20261211-001／Q1
// 逐字节流式解析：调用方把收到的任意 TCP 分段 append 进来，解析器按序产出完整帧；
// 不完整帧保留在缓冲区等后续分段；非法长度安全拒绝，不抛、不越界。
// 索引语义：全程以 `Data.startIndex` 为基准；`Data.removeFirst` 之后 startIndex 不再是 0，
// 绝不假设零起始下标（原 processFrames() 用 frameBuffer[0]／[1] 在此直接越界，
// macOS 第 5 轮 signal 5 的已确认缺陷，见诊断裁决 D03）。

import Foundation

/// WebSocket 帧解析器（RFC 6455 帧头／掩码／payload，测试用）。
struct WebSocketFrameParser {
    struct Frame {
        let opcode: UInt8
        let payload: Data
    }

    enum Outcome {
        /// 当前缓冲不足一个完整帧，等后续分段。
        case needMoreData
        /// 产出一个完整帧。
        case frame(Frame)
        /// 64 位长度超过 Int.max：非法长度，调用方应关闭连接（不抛、不越界）。
        case invalidLength
    }

    private var buffer = Data()

    mutating func append(_ data: Data) {
        buffer.append(data)
    }

    var bufferedByteCount: Int { buffer.count }

    /// 尝试解析下一帧。调用方循环调用直到返回 .needMoreData 或 .invalidLength。
    mutating func nextFrame() -> Outcome {
        guard buffer.count >= 2 else { return .needMoreData }
        let base = buffer.startIndex
        let b0 = buffer[base]
        let b1 = buffer[buffer.index(after: base)]
        let opcode = b0 & 0x0F
        let masked = (b1 & 0x80) != 0
        var payloadLength = Int(b1 & 0x7F)
        var headerLength = 2
        if payloadLength == 126 {
            guard buffer.count >= 4 else { return .needMoreData }
            payloadLength = Int(buffer[buffer.index(base, offsetBy: 2)]) << 8
                | Int(buffer[buffer.index(base, offsetBy: 3)])
            headerLength = 4
        } else if payloadLength == 127 {
            guard buffer.count >= 10 else { return .needMoreData }
            var length: UInt64 = 0
            for i in 0..<8 {
                length = (length << 8) | UInt64(buffer[buffer.index(base, offsetBy: 2 + i)])
            }
            guard length <= UInt64(Int.max) else { return .invalidLength }
            payloadLength = Int(length)
            headerLength = 10
        }
        var maskKey: [UInt8] = []
        if masked {
            // 长度相加前先验证剩余长度，避免 headerLength + 4 整数溢出。
            guard buffer.count - headerLength >= 4 else { return .needMoreData }
            let maskStart = buffer.index(base, offsetBy: headerLength)
            maskKey = [
                buffer[maskStart],
                buffer[buffer.index(after: maskStart)],
                buffer[buffer.index(maskStart, offsetBy: 2)],
                buffer[buffer.index(maskStart, offsetBy: 3)],
            ]
            headerLength += 4
        }
        // 长度相加前先验证剩余长度，避免 headerLength + payloadLength 整数溢出。
        guard payloadLength <= buffer.count - headerLength else { return .needMoreData }
        let payloadStart = buffer.index(base, offsetBy: headerLength)
        let payloadEnd = buffer.index(payloadStart, offsetBy: payloadLength)
        var payload = [UInt8](buffer[payloadStart..<payloadEnd])
        if masked {
            for i in payload.indices {
                payload[i] ^= maskKey[i % 4]
            }
        }
        buffer.removeFirst(headerLength + payloadLength)
        return .frame(Frame(opcode: opcode, payload: Data(payload)))
    }
}

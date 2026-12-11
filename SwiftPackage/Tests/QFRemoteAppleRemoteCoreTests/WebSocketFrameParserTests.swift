// P47 D03 · WebSocket 帧解析器专项测试（WS-01～WS-03 确定性单测）
// QFR-300-P47-IMPLEMENTATION-AUTH-20261211-001／Q1
// 不依赖真实网络：直接喂字节分段，验证解析器本身。
// WS-01 连续多帧无越界、无丢帧；WS-02 TCP 分段正确重组；WS-03 一次接收多帧按序处理。

import XCTest

// 注意：本文件与 WebSocketFrameParser.swift 同属 QFRemoteAppleRemoteCoreTests 目标，
// 直接访问解析器，不 import 本目标自身。

final class WebSocketFrameParserTests: XCTestCase {

    /// 构造一个客户端掩码帧（RFC 6455：客户端帧必须掩码）。
    private func maskedFrame(opcode: UInt8, payload: [UInt8], mask: [UInt8] = [0x11, 0x22, 0x33, 0x44]) -> Data {
        var frame = Data()
        frame.append(0x80 | opcode)
        if payload.count < 126 {
            frame.append(UInt8(0x80 | payload.count))
        } else if payload.count < 65536 {
            frame.append(0x80 | 126)
            frame.append(UInt8((payload.count >> 8) & 0xFF))
            frame.append(UInt8(payload.count & 0xFF))
        } else {
            frame.append(0x80 | 127)
            var length = UInt64(payload.count).bigEndian
            frame.append(Data(bytes: &length, count: 8))
        }
        frame.append(contentsOf: mask)
        for (i, byte) in payload.enumerated() {
            frame.append(byte ^ mask[i % 4])
        }
        return frame
    }

    /// 构造一个服务端无掩码帧。
    private func unmaskedFrame(opcode: UInt8, payload: [UInt8]) -> Data {
        var frame = Data()
        frame.append(0x80 | opcode)
        if payload.count < 126 {
            frame.append(UInt8(payload.count))
        } else if payload.count < 65536 {
            frame.append(126)
            frame.append(UInt8((payload.count >> 8) & 0xFF))
            frame.append(UInt8(payload.count & 0xFF))
        } else {
            frame.append(127)
            var length = UInt64(payload.count).bigEndian
            frame.append(Data(bytes: &length, count: 8))
        }
        frame.append(contentsOf: payload)
        return frame
    }

    /// WS-01：连续多帧无越界、无丢帧。关键：第一帧解析后 buffer 已 removeFirst，
    /// startIndex 不再是 0；第二、三帧必须仍正确解析（原 frameBuffer[0] 缺陷在此触发）。
    func testParser_MultipleFrames_NoOutOfBounds_NoLoss() {
        var parser = WebSocketFrameParser()
        parser.append(maskedFrame(opcode: 1, payload: Array("hello-1".utf8)))
        parser.append(maskedFrame(opcode: 1, payload: Array("hello-2".utf8)))
        parser.append(maskedFrame(opcode: 2, payload: [0x00, 0x01, 0x02, 0x03]))
        var frames: [WebSocketFrameParser.Frame] = []
        while true {
            switch parser.nextFrame() {
            case .needMoreData:
                XCTAssertEqual(frames.count, 3, "三帧应全部产出后才缺数据")
                XCTAssertEqual(parser.bufferedByteCount, 0, "三帧消费完缓冲区应为空")
                XCTAssertEqual(frames[0].opcode, 1)
                XCTAssertEqual(frames[0].payload, Data("hello-1".utf8))
                XCTAssertEqual(frames[1].opcode, 1)
                XCTAssertEqual(frames[1].payload, Data("hello-2".utf8))
                XCTAssertEqual(frames[2].opcode, 2)
                XCTAssertEqual(frames[2].payload, Data([0x00, 0x01, 0x02, 0x03]))
                return
            case .invalidLength:
                XCTFail("合法帧不得报非法长度")
                return
            case .frame(let frame):
                frames.append(frame)
            }
        }
    }

    /// WS-02：TCP 分段接收正确重组。一帧逐字节喂入，前 11 字节都缺数据，最后 1 字节到齐才产出。
    func testParser_SplitAcrossSegments_Reassembles() {
        var parser = WebSocketFrameParser()
        let frame = maskedFrame(opcode: 1, payload: Array("after-ping".utf8))
        XCTAssertEqual(frame.count, 16, "掩码帧：2 字节头＋4 字节掩码＋10 字节 payload")
        for i in 0..<(frame.count - 1) {
            parser.append(frame[i..<(i + 1)])
            if case .frame = parser.nextFrame() {
                XCTFail("第 \(i + 1) 字节时尚不完整，不得产出帧")
                return
            }
        }
        parser.append(frame[(frame.count - 1)...])
        switch parser.nextFrame() {
        case .frame(let parsed):
            XCTAssertEqual(parsed.opcode, 1)
            XCTAssertEqual(parsed.payload, Data("after-ping".utf8))
        case .needMoreData:
            XCTFail("最后一字节到齐后应产出帧")
        case .invalidLength:
            XCTFail("合法帧不得报非法长度")
        }
        XCTAssertEqual(parser.bufferedByteCount, 0)
    }

    /// WS-03：一次接收多帧正确按序处理。三帧一次 append，须按序产出三帧。
    func testParser_ThreeFramesInOneReceive_InOrder() {
        var parser = WebSocketFrameParser()
        var blob = Data()
        blob.append(maskedFrame(opcode: 1, payload: Array("one".utf8)))
        blob.append(maskedFrame(opcode: 1, payload: Array("two".utf8)))
        blob.append(maskedFrame(opcode: 9, payload: Array("ping".utf8)))
        parser.append(blob)
        var payloads: [Data] = []
        var opcodes: [UInt8] = []
        while true {
            switch parser.nextFrame() {
            case .needMoreData:
                XCTAssertEqual(payloads, [Data("one".utf8), Data("two".utf8), Data("ping".utf8)])
                XCTAssertEqual(opcodes, [1, 1, 9])
                return
            case .invalidLength:
                XCTFail("合法帧不得报非法长度")
                return
            case .frame(let frame):
                opcodes.append(frame.opcode)
                payloads.append(frame.payload)
            }
        }
    }

    /// 掩码解码：掩码键轮换异或须还原原文；空 payload 的 Ping 帧须正常产出。
    func testParser_MaskedPayloadUnmasked_EmptyPing() {
        var parser = WebSocketFrameParser()
        parser.append(maskedFrame(opcode: 1, payload: [0x00, 0xFF, 0x7F, 0x80, 0x01], mask: [0xAA, 0xBB, 0xCC, 0xDD]))
        parser.append(maskedFrame(opcode: 9, payload: []))
        switch parser.nextFrame() {
        case .frame(let frame):
            XCTAssertEqual(frame.opcode, 1)
            XCTAssertEqual(frame.payload, Data([0x00, 0xFF, 0x7F, 0x80, 0x01]))
        default:
            XCTFail("首帧应正常产出")
        }
        switch parser.nextFrame() {
        case .frame(let frame):
            XCTAssertEqual(frame.opcode, 9)
            XCTAssertEqual(frame.payload.count, 0)
        default:
            XCTFail("空 Ping 帧应正常产出")
        }
        XCTAssertEqual(parser.bufferedByteCount, 0)
    }

    /// 16 位扩展长度（126）：200 字节 payload 须完整解析；126 头只到 3 字节时须等数据。
    func testParser_ExtendedLength126() {
        var parser = WebSocketFrameParser()
        let big = [UInt8](repeating: 0x5A, count: 200)
        parser.append(unmaskedFrame(opcode: 2, payload: big))
        switch parser.nextFrame() {
        case .frame(let frame):
            XCTAssertEqual(frame.opcode, 2)
            XCTAssertEqual(frame.payload, Data(big))
        default:
            XCTFail("200 字节帧应正常产出")
        }
        // 126 头不完整：只喂 3 字节（操作码＋长度标记＋长度高字节），须等数据。
        var partial = WebSocketFrameParser()
        partial.append(Data([0x82, 126, 0x00]))
        if case .frame = partial.nextFrame() {
            XCTFail("126 头不完整时不得产出帧")
        }
        partial.append(Data([0xC8]))
        if case .frame = partial.nextFrame() {
            XCTFail("只有头、缺 payload 时不得产出帧")
        }
    }

    /// 64 位扩展长度（127）：70000 字节 payload 须完整解析。
    func testParser_ExtendedLength127() {
        var parser = WebSocketFrameParser()
        let huge = [UInt8](repeating: 0xA5, count: 70000)
        parser.append(unmaskedFrame(opcode: 2, payload: huge))
        switch parser.nextFrame() {
        case .frame(let frame):
            XCTAssertEqual(frame.opcode, 2)
            XCTAssertEqual(frame.payload, Data(huge))
        default:
            XCTFail("70000 字节帧应正常产出")
        }
        XCTAssertEqual(parser.bufferedByteCount, 0)
    }

    /// 非法长度：64 位长度超过 Int.max 须报 invalidLength，不得溢出、不得越界。
    func testParser_InvalidLength127_Rejected() {
        var parser = WebSocketFrameParser()
        var header = Data([0x82, 127])
        var length = (UInt64(Int.max) + 1).bigEndian
        header.append(Data(bytes: &length, count: 8))
        parser.append(header)
        switch parser.nextFrame() {
        case .invalidLength:
            break // 预期：安全拒绝
        case .needMoreData:
            XCTFail("非法长度应立即拒绝，不应等数据")
        case .frame:
            XCTFail("非法长度不得产出帧")
        }
    }

    /// 不完整帧头：只有 1 字节时须等数据，不越界。
    func testParser_SingleByte_NeedMoreData() {
        var parser = WebSocketFrameParser()
        parser.append(Data([0x81]))
        if case .frame = parser.nextFrame() {
            XCTFail("只有 1 字节时不得产出帧")
        }
        XCTAssertEqual(parser.bufferedByteCount, 1)
    }
}

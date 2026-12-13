import XCTest
@testable import AppleClientServices

final class LiveTransferAPITests: XCTestCase {

    // MARK: 设备 stats / resolve

    func testMapStatsDevices() throws {
        let json = """
        {"ok":true,"devices":[
          {"nodeid":"node//abc123","name":"台式机","os":"Windows 11","group":"默认","online":true,"stale":false},
          {"nodeid":"","name":"笔记本","os":"","group":"","online":false,"stale":true}],
         "groups":["默认"],"onlineCount":1,"deviceCount":2}
        """
        let devices = try LiveTransferAPI.mapStatsDevices(data: Data(json.utf8))
        XCTAssertEqual(devices.count, 2)
        XCTAssertEqual(devices[0].nodeID, "abc123")
        XCTAssertEqual(devices[0].name, "台式机")
        XCTAssertTrue(devices[0].online)
        XCTAssertEqual(devices[1].nodeID, "")
        XCTAssertTrue(devices[1].stale)
    }

    func testMapStatsDevicesNullAndError() throws {
        let nullJSON = #"{"ok":true,"devices":null,"deviceCount":null}"#
        XCTAssertThrowsError(try LiveTransferAPI.mapStatsDevices(data: Data(nullJSON.utf8)))
        XCTAssertTrue(try LiveTransferAPI.mapStatsDevices(data: Data(#"{"ok":true,"devices":[]}"#.utf8)).isEmpty)
        let errJSON = #"{"ok":false,"code":"UNAUTHORIZED","msg":"登录已过期"}"#
        XCTAssertThrowsError(try LiveTransferAPI.mapStatsDevices(data: Data(errJSON.utf8))) {
            XCTAssertEqual($0 as? TransferAPIError,
                           .server(code: "UNAUTHORIZED", message: "登录已过期"))
        }
    }

    func testMapResolveNodeID() {
        let ok = #"{"ok":true,"nodeid":"node//xyz","name":"台式机","online":true}"#
        XCTAssertEqual(LiveTransferAPI.mapResolveNodeID(data: Data(ok.utf8)), "xyz")
        // 离线仍带可用 nodeid（文件暂存待收）。
        let offline = #"{"ok":false,"code":"OFFLINE","nodeid":"xyz","name":"台式机","msg":"不在线"}"#
        XCTAssertEqual(LiveTransferAPI.mapResolveNodeID(data: Data(offline.utf8)), "xyz")
        // 同名歧义/找不到不猜。
        let ambiguous = #"{"ok":false,"code":"AMBIGUOUS","candidates":[{"nodeid":"a"},{"nodeid":"b"}]}"#
        XCTAssertNil(LiveTransferAPI.mapResolveNodeID(data: Data(ambiguous.utf8)))
        let notFound = #"{"ok":false,"code":"NOT_FOUND","msg":"没有找到"}"#
        XCTAssertNil(LiveTransferAPI.mapResolveNodeID(data: Data(notFound.utf8)))
        XCTAssertNil(LiveTransferAPI.mapResolveNodeID(data: Data("garbage".utf8)))
    }

    // MARK: 收件箱 / 已发送 / 发送回执

    func testMapInboxWithLimitsAndClipboardFlag() throws {
        let json = """
        {"ok":true,"files":[
          {"id":"fs_1","filename":"报告.pdf","size":1024,"fromNode":"nodeA","toNode":"nodeB",
           "status":"staged","createdAt":1800000000000,"expiresAt":1800086400000,
           "deliveredAt":null,"downloadedAt":null},
          {"id":"fs_2","filename":"qf-clipboard-1800000000.txt","size":12,"fromNode":"",
           "toNode":"nodeB","status":"delivered","createdAt":1800000001000,
           "expiresAt":1800086401000,"deliveredAt":1800000002000,"downloadedAt":1800000001500}],
         "limits":{"maxBytes":209715200,"stageMs":86400000}}
        """
        let result = try LiveTransferAPI.mapInbox(data: Data(json.utf8))
        XCTAssertEqual(result.files.count, 2)
        XCTAssertEqual(result.limits, TransferLimits(maxBytes: 209_715_200, stageMs: 86_400_000))
        let first = result.files[0]
        XCTAssertEqual(first.filename, "报告.pdf")
        XCTAssertEqual(first.size, 1024)
        XCTAssertEqual(first.statusText, "待接收")
        XCTAssertFalse(first.isClipboard)
        XCTAssertEqual(first.createdAt, Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertNil(first.deliveredAt)
        XCTAssertTrue(result.files[1].isClipboard)
        XCTAssertEqual(result.files[1].statusText, "已送达")
        XCTAssertNotNil(result.files[1].downloadedAt)
    }

    func testOnlyExplicitEmptyListIsEmpty() throws {
        XCTAssertTrue(try LiveTransferAPI.mapInbox(data: Data(#"{"ok":true,"files":[]}"#.utf8)).files.isEmpty)
        let item = #"{"id":"fs_a","size":1,"toNode":"A","status":"staged"}"#
        for bad in [#"{"ok":true}"#, #"{"ok":1,"files":[]}"#, #"{"ok":true,"files":null}"#,
                    #"{"ok":true,"files":[{}]}"#, #"{"ok":true,"files":[\#(item),{}]}"#,
                    #"{"ok":true,"files":[\#(item),\#(item)]}"#] {
            XCTAssertThrowsError(try LiveTransferAPI.mapInbox(data: Data(bad.utf8)))
        }
    }

    func testDeliveryRequiresExactReceipt() throws {
        let good = #"{"ok":true,"id":"fs_a","status":"delivered"}"#
        XCTAssertEqual(try LiveTransferAPI.mapAcknowledgement(data: Data(good.utf8), expectedID: "fs_a"), "delivered")
        for bad in [#"{"ok":true}"#, #"{"ok":true,"id":"fs_a"}"#,
                    #"{"ok":true,"id":"fs_b","status":"delivered"}"#,
                    #"{"ok":true,"id":"fs_a","status":"staged"}"#,
                    #"{"ok":1,"id":"fs_a","status":"delivered"}"#,
                    #"{"ok":false,"id":"fs_a","status":"delivered"}"#] {
            XCTAssertThrowsError(try LiveTransferAPI.mapAcknowledgement(data: Data(bad.utf8), expectedID: "fs_a"))
        }
        for bad in [#"{"ok":true,"id":"fs_a"}"#, #"{"ok":true,"id":"fs_a","size":true}"#,
                    #"{"ok":true,"id":"fs_a","size":0}"#] {
            XCTAssertThrowsError(try LiveTransferAPI.mapSendReceipt(data: Data(bad.utf8)))
        }
    }

    func testMapSentWithoutLimits() throws {
        let json = #"{"ok":true,"files":[{"id":"fs_9","filename":"a.txt","size":3,"fromNode":"iPhone","toNode":"nodeB","status":"expired","createdAt":1800000000000,"expiresAt":1800086400000,"deliveredAt":null,"downloadedAt":null}]}"#
        let result = try LiveTransferAPI.mapInbox(data: Data(json.utf8))
        XCTAssertNil(result.limits)
        XCTAssertEqual(result.files.first?.statusText, "已过期")
    }

    func testMapSendReceiptAndServerError() throws {
        let ok = #"{"ok":true,"id":"fs_abc","size":42,"expiresAt":1800086400000}"#
        let receipt = try LiveTransferAPI.mapSendReceipt(data: Data(ok.utf8))
        XCTAssertEqual(receipt.id, "fs_abc")
        XCTAssertEqual(receipt.size, 42)
        XCTAssertEqual(receipt.expiresAt, Date(timeIntervalSince1970: 1_800_086_400))

        let tooLarge = #"{"ok":false,"code":"TOO_LARGE","msg":"文件超过单文件上限（200 MB）。"}"#
        XCTAssertThrowsError(try LiveTransferAPI.mapSendReceipt(data: Data(tooLarge.utf8))) {
            XCTAssertEqual($0 as? TransferAPIError,
                           .server(code: "TOO_LARGE", message: "文件超过单文件上限（200 MB）。"))
        }
        XCTAssertThrowsError(try LiveTransferAPI.mapSendReceipt(data: Data("{}".utf8)))
    }

    // MARK: 发送载荷 / 校验 / 剪贴板命名

    func testSendPayload() {
        let payload = LiveTransferAPI.sendPayload(
            filename: "a/b\\c.txt", data: Data("hi".utf8), toNode: "nodeB", fromNode: "iPhone")
        XCTAssertEqual(payload["filename"] as? String, "a_b_c.txt")
        XCTAssertEqual(payload["toNode"] as? String, "nodeB")
        XCTAssertEqual(payload["fromNode"] as? String, "iPhone")
        XCTAssertEqual(payload["contentBase64"] as? String, Data("hi".utf8).base64EncodedString())
        XCTAssertEqual(LiveTransferAPI.sanitizedFilename(""), "file")
        XCTAssertEqual(LiveTransferAPI.sanitizedFilename(String(repeating: "x", count: 300)).count, 200)
    }

    func testValidateSend() {
        XCTAssertNoThrow(try LiveTransferAPI.validateSend(
            byteCount: 10, toNode: "nodeB", fromNode: "iPhone", maxBytes: 100))
        XCTAssertThrowsError(try LiveTransferAPI.validateSend(
            byteCount: 10, toNode: "", fromNode: "iPhone", maxBytes: 100)) {
            XCTAssertEqual($0 as? TransferAPIError, .missingTarget)
        }
        XCTAssertThrowsError(try LiveTransferAPI.validateSend(
            byteCount: 10, toNode: "nodeB", fromNode: "nodeB", maxBytes: 100)) {
            XCTAssertEqual($0 as? TransferAPIError, .sameNode)
        }
        XCTAssertThrowsError(try LiveTransferAPI.validateSend(
            byteCount: 0, toNode: "nodeB", fromNode: "iPhone", maxBytes: 100)) {
            XCTAssertEqual($0 as? TransferAPIError, .emptyContent)
        }
        XCTAssertThrowsError(try LiveTransferAPI.validateSend(
            byteCount: 101, toNode: "nodeB", fromNode: "iPhone", maxBytes: 100)) {
            XCTAssertEqual($0 as? TransferAPIError, .tooLarge(limit: 100))
        }
    }

    func testClipboardFilename() {
        let name = LiveTransferAPI.clipboardFilename(at: Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertEqual(name, "qf-clipboard-1800000000.txt")
        XCTAssertTrue(LiveTransferAPI.isClipboardFilename(name))
        XCTAssertFalse(LiveTransferAPI.isClipboardFilename("qf-clipboard-1.pdf"))
        XCTAssertFalse(LiveTransferAPI.isClipboardFilename("报告.txt"))
    }

    func testEncodeComponentAndErrorMessages() {
        XCTAssertEqual(LiveTransferAPI.encodeComponent("a b&c=d"), "a%20b%26c%3Dd")
        XCTAssertEqual(LiveTransferAPI.encodeComponent("fs_abc-1.2~x"), "fs_abc-1.2~x")
        XCTAssertEqual(TransferAPIError.unauthorized.userMessage, "登录已过期，请重新登录后再试。")
        XCTAssertEqual(TransferAPIError.tooLarge(limit: 200 * 1024 * 1024).userMessage,
                       "文件超过单文件上限（200 MB），无法发送。")
        XCTAssertEqual(TransferAPIError.server(code: "IO", message: "").userMessage,
                       "操作失败，请稍后再试。")
    }
}

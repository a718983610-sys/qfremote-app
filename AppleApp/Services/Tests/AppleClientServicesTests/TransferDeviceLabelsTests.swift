import XCTest
import AppleClientServices

final class TransferDeviceLabelsTests: XCTestCase {
    private func device(_ id: String, _ name: String, os: String = "", online: Bool = true,
                        stale: Bool = false) -> TransferDevice {
        TransferDevice(nodeID: id, name: name, os: os, group: "", online: online, stale: stale)
    }

    func testSharedClientTagAndOmittedSenderAreNotProofOfOrigin() {
        let labels = TransferDeviceLabels(nil)
        XCTAssertEqual(labels.source(LiveTransferAPI.localFromNode), "Apple 客户端（具体设备未核实）")
        XCTAssertEqual(labels.source(""), "未注明")
        XCTAssertEqual(labels.source(" \n"), "未注明")
        XCTAssertEqual(labels.source("not-listed"), "设备未核实")
        XCTAssertEqual(labels.destination(""), "设备未核实")
        XCTAssertEqual(labels.destination(LiveTransferAPI.localFromNode), "设备未核实")
    }

    func testStableNamesakesAcrossRosterOrderWithoutExposingNodeIDs() {
        let first = device("node-a", " Work   PC ", os: "Windows 11")
        let second = device("node-b", "work PC", os: "Windows 10", online: false)
        for list in [[first, second], [second, first]] {
            let labels = TransferDeviceLabels(list)
            XCTAssertTrue(labels.hasNamesakes)
            XCTAssertEqual(labels.destination(first.nodeID), "Work PC · Windows 11 · 同名 1/2")
            XCTAssertEqual(labels.option(first), labels.destination(first.nodeID))
            XCTAssertEqual(labels.option(second), "work PC · Windows 10 · 同名 2/2（离线，暂存待收）")
            XCTAssertEqual(labels.source(second.nodeID), "设备「work PC · Windows 10 · 同名 2/2」")
        }
    }

    func testMissingAndAmbiguousRowsNeverBorrowAnotherName() {
        let one = device("duplicate", "旧名"), two = device("duplicate", "新名")
        let stale = device("retired", "失效", stale: true)
        let labels = TransferDeviceLabels([one, two, stale, device("", "无节点"), device("unique", "工作站")])
        XCTAssertEqual(labels.destination("duplicate"), "设备未核实")
        XCTAssertEqual(labels.option(one), "设备未核实")
        XCTAssertEqual(labels.source("retired"), "设备未核实")
        XCTAssertEqual(labels.source(""), "未注明")
        XCTAssertFalse(labels.hasNamesakes)
        XCTAssertEqual(labels.destination("unique"), "工作站")
    }

    func testUnnamedDevicesStayDistinctAndAliasIsNotAnAttribution() {
        let labels = TransferDeviceLabels([device("a", " "), device("b", ""), device("c", "本机")])
        XCTAssertEqual(labels.destination("a"), "未命名设备 · 同名 1/2")
        XCTAssertEqual(labels.destination("b"), "未命名设备 · 同名 2/2")
        XCTAssertEqual(labels.source("c"), "设备「本机」")
    }

    func testActualResponseMappingKeepsDisplaySeparateFromRouting() throws {
        let roster = Data(#"{"ok":true,"devices":[{"nodeid":"node//abc","name":"办公室","online":true}]}"#.utf8)
        let inbox = Data(#"{"ok":true,"files":[{"id":"row","filename":"sample","size":1,"toNode":"abc","status":"staged"}]}"#.utf8)
        let devices = try LiveTransferAPI.mapStatsDevices(data: roster)
        let item = try XCTUnwrap(LiveTransferAPI.mapInbox(data: inbox).files.first)
        let labels = TransferDeviceLabels(devices)
        XCTAssertEqual(labels.source(item.fromNode), "未注明")
        XCTAssertEqual(labels.destination(item.toNode), "办公室")
        XCTAssertEqual(item.toNode, "abc")
        XCTAssertEqual(devices.first?.nodeID, "abc")
    }
}

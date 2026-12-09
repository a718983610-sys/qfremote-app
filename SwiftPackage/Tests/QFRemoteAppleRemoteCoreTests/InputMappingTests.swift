// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选测试，未经编译验证；全部测试方法 NOT_RUN（本机无 Swift 工具链，
// swift／swiftc／xcodebuild 均不存在，测试进程从未建立）。静态阅读不等于执行结果。
import XCTest
@testable import QFRemoteAppleRemoteCore

/// 输入映射检查：每类手势一个测试方法，另加双指缩放不支持项。
/// 覆盖计数：8 个方法，0 执行，8 NOT_RUN。
final class InputMappingTests: XCTestCase {
    private let viewSize = CGSize(width: 384, height: 216)
    private let remoteSize = RemoteDesktopSize(width: 1920, height: 1080)

    func testSingleTap_MapsToLeftClick() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .singleTap, at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [
            .mouseDown(button: .left, point: RemotePoint(x: 960, y: 540)),
            .mouseUp(button: .left, point: RemotePoint(x: 960, y: 540)),
        ])
    }
    func testDrag_MapsToLeftDownMoveUp() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .drag, at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [
            .mouseDown(button: .left, point: RemotePoint(x: 960, y: 540)),
            .mouseMove(point: RemotePoint(x: 960, y: 540)),
            .mouseUp(button: .left, point: RemotePoint(x: 960, y: 540)),
        ])
    }
    func testLongPress_MapsToRightClick() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .longPress, at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [
            .mouseDown(button: .right, point: RemotePoint(x: 960, y: 540)),
            .mouseUp(button: .right, point: RemotePoint(x: 960, y: 540)),
        ])
    }
    func testTwoFingerScroll_MapsToWheel() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .twoFingerScroll(deltaX: 0, deltaY: -120), at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [.mouseWheel(deltaX: 0, deltaY: -120)])
    }
    func testTwoFingerTap_MapsToRightClick() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .twoFingerTap, at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [
            .mouseDown(button: .right, point: RemotePoint(x: 960, y: 540)),
            .mouseUp(button: .right, point: RemotePoint(x: 960, y: 540)),
        ])
    }
    func testTwoFingerZoom_IsUnsupported() {
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .twoFingerZoom, at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertTrue(events.isEmpty)
        XCTAssertNotNil(reason)
    }
    func testTextInput_MapsToPerCharacterKeyEvents() {
        // 文本输入不走 /text（合同禁用），逐字符发 keyDown／keyUp。
        var reason: String?
        let events = RemoteInputMapper.map(
            gesture: .textInput("ab"), at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
        XCTAssertNil(reason)
        XCTAssertEqual(events, [
            .keyDown(key: "a"), .keyUp(key: "a"),
            .keyDown(key: "b"), .keyUp(key: "b"),
        ])
    }
    func testFunctionKeys_MapToKeyEvents() {
        for key in FunctionKey.allCases {
            var reason: String?
            let events = RemoteInputMapper.map(
                gesture: .functionKey(key), at: ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
                viewSize: viewSize, remoteSize: remoteSize, unsupportedReason: &reason)
            XCTAssertNil(reason)
            XCTAssertEqual(events, [.keyDown(key: key.rawValue), .keyUp(key: key.rawValue)])
        }
    }
}

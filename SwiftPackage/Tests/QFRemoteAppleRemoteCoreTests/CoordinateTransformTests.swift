// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本文件为隔离候选测试，未经编译验证；全部测试方法 NOT_RUN（本机无 Swift 工具链，
// swift／swiftc／xcodebuild 均不存在，测试进程从未建立）。静态阅读不等于执行结果。
// 坐标换算样例的数值已由交付内静态自查脚本（selftest/run-selftest.py）用 Python 独立复算，
// 复算结论见 selftest-output.log；本文件内的断言本身未执行。
import XCTest
@testable import QFRemoteAppleRemoteCore

/// 坐标换算数值自查：例 A–D 各一个测试方法，另加黑边外点与零尺寸守卫。
/// 覆盖计数：7 个方法，0 执行，7 NOT_RUN。
final class CoordinateTransformTests: XCTestCase {
    func testExampleA_AspectFit_NoLetterbox() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 192, y: 108), fillMode: .aspectFit,
            viewSize: CGSize(width: 384, height: 216),
            remoteSize: RemoteDesktopSize(width: 1920, height: 1080))
        XCTAssertEqual(result, .mapped(RemotePoint(x: 960, y: 540)))
    }
    func testExampleB_AspectFit_Letterbox() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 195, y: 422), fillMode: .aspectFit,
            viewSize: CGSize(width: 390, height: 844),
            remoteSize: RemoteDesktopSize(width: 1920, height: 1080))
        XCTAssertEqual(result, .mapped(RemotePoint(x: 960, y: 540)))
    }
    func testExampleB_OutsideDisplayedArea_Letterbox() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 195, y: 100), fillMode: .aspectFit,
            viewSize: CGSize(width: 390, height: 844),
            remoteSize: RemoteDesktopSize(width: 1920, height: 1080))
        XCTAssertEqual(result, .outsideDisplayedArea)
    }
    func testExampleC_AspectFill_Cropped() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 422, y: 195), fillMode: .aspectFill,
            viewSize: CGSize(width: 844, height: 390),
            remoteSize: RemoteDesktopSize(width: 1280, height: 720))
        XCTAssertEqual(result, .mapped(RemotePoint(x: 640, y: 360)))
    }
    func testExampleD_Stretch() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 195, y: 422), fillMode: .stretch,
            viewSize: CGSize(width: 390, height: 844),
            remoteSize: RemoteDesktopSize(width: 1920, height: 1080))
        XCTAssertEqual(result, .mapped(RemotePoint(x: 960, y: 540)))
    }
    func testAspectFill_PointBeyondDisplayedWidth_Outside() {
        // 例 C 的显示区宽恰为视图宽 844：x=900 超出显示区 → 无映射。
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 900, y: 195), fillMode: .aspectFill,
            viewSize: CGSize(width: 844, height: 390),
            remoteSize: RemoteDesktopSize(width: 1280, height: 720))
        XCTAssertEqual(result, .outsideDisplayedArea)
    }
    func testZeroSize_ReturnsOutside() {
        let result = CoordinateTransform.viewPointToRemote(
            ViewPoint(x: 0, y: 0), fillMode: .aspectFit,
            viewSize: CGSize(width: 0, height: 0),
            remoteSize: RemoteDesktopSize(width: 1920, height: 1080))
        XCTAssertEqual(result, .outsideDisplayedArea)
    }
}

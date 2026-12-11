import XCTest
import CoreGraphics
import QFRemoteAppleRemoteCore
import AppleClientServices

final class RemotePresentationTests: XCTestCase {
    func testPhaseCannotInventLiveState() {
        XCTAssertEqual(RemotePresentationPhase(core: .idle), .disconnected)
        XCTAssertEqual(RemotePresentationPhase(core: .opening), .connecting)
        XCTAssertEqual(RemotePresentationPhase(core: .live), .controlling)
        XCTAssertEqual(RemotePresentationPhase(core: .closing), .finishing)
    }
    func testLetterboxAndPinchEmitNoEvents() {
        let size = CGSize(width: 400, height: 400)
        let desktop = RemoteDesktopSize(width: 1920, height: 1080)
        XCTAssertEqual(RemotePresentation.previewInput(.singleTap, location: CGPoint(x: 200, y: 10), viewport: size, remote: desktop).events.count, 0)
        XCTAssertEqual(RemotePresentation.previewInput(.singleTap, location: CGPoint(x: 200, y: 200), viewport: size, remote: desktop).events.count, 2)
        XCTAssertNotNil(RemotePresentation.previewInput(.twoFingerZoom, location: .zero, viewport: size, remote: desktop).reason)
    }
    func testReconnectBudgetAndIntervals() {
        XCTAssertEqual(RemotePresentation.recoveryDelay(for: 1, approvalsUsed: 0), 3)
        XCTAssertEqual(RemotePresentation.recoveryDelay(for: 3, approvalsUsed: 2), 30)
        XCTAssertEqual(RemotePresentation.recoveryDelay(for: 4, approvalsUsed: 0), 60)
        XCTAssertNil(RemotePresentation.recoveryDelay(for: 4, approvalsUsed: 3))
    }
}

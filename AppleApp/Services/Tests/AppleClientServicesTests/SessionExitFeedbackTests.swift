import XCTest
import AppleClientServices

final class SessionExitFeedbackTests: XCTestCase {
    func testActionCopyOnlyDescribesWhatCanBeObservedLocally() {
        let phases: [SessionDisplayState.Phase] = [.loading, .pageLoaded, .failure("private diagnostic")]
        XCTAssertEqual(phases.map(\.exitTitle), ["取消并返回", "关闭页面并返回", "返回设备列表"])
        for phase in phases {
            let message = phase.exitTitle + phase.exitHint
            XCTAssertTrue(message.contains("设备列表"))
            for claim in ["断开", "已连接", "不影响远端", "private diagnostic"] {
                XCTAssertFalse(message.contains(claim))
            }
        }
        XCTAssertTrue(phases[0].exitHint.contains("停止等待"))
        XCTAssertTrue(phases[1].exitHint.contains("本机"))
        XCTAssertTrue(phases[2].exitHint.contains("不会自动重试"))
    }

    func testSlowWaitIsNotAttributedToANavigationOrResult() throws {
        var feedback = SessionLoadingFeedback()
        let ticket = try XCTUnwrap(feedback.begin(active: true, attempt: 12))
        XCTAssertNil(feedback.hint(for: 12, active: true))
        feedback.didWait(ticket)
        let hint = try XCTUnwrap(feedback.hint(for: 12, active: true))
        XCTAssertTrue(hint.contains("返回设备列表"))
        for claim in ["页面加载", "核对", "已连接", "失败", "%"] {
            XCTAssertFalse(hint.contains(claim))
        }
        XCTAssertNil(feedback.hint(for: 12, active: false))
    }

    func testNewAttemptCannotBorrowAnOldHintBeforeTaskRestart() throws {
        var feedback = SessionLoadingFeedback()
        let old = try XCTUnwrap(feedback.begin(active: true, attempt: 1))
        feedback.didWait(old)
        XCTAssertNotNil(feedback.hint(for: 1, active: true))
        XCTAssertNil(feedback.hint(for: 2, active: true))
        let retry = try XCTUnwrap(feedback.begin(active: true, attempt: 2))
        feedback.didWait(old)
        XCTAssertNil(feedback.hint(for: 2, active: true))
        feedback.didWait(retry)
        XCTAssertNotNil(feedback.hint(for: 2, active: true))
        XCTAssertNil(feedback.hint(for: 1, active: true))
        feedback.begin(active: false)
        XCTAssertNil(feedback.hint(for: 2, active: true))
    }
}

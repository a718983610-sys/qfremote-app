import XCTest
import AppleClientServices

final class TransferActivityTests: XCTestCase {
    private let id = "fixture-file-id"

    func testOnlyTheRequestedSendButtonChanges() {
        var activity = TransferActivity()
        for action in [TransferActivity.Action.sendFile, .sendText] {
            XCTAssertTrue(activity.begin(action))
            XCTAssertEqual(activity.fileTitle(refreshing: false),
                           action == .sendFile ? "正在发送文件…" : "发送到所选设备")
            XCTAssertEqual(activity.textTitle(refreshing: false),
                           action == .sendText ? "正在发送文字…" : "发送文字到所选设备")
            XCTAssertNil(activity.progress(for: id, refreshing: false))
            activity.finish()
        }
    }

    func testOnlyTheMatchingRowReportsProgress() throws {
        var activity = TransferActivity()
        let rows: [(TransferActivity.Action, String)] = [
            (.download(id), "下载文件"), (.previewText(id), "确认后才会写入"), (.confirmSave(id), "等待送达回执")
        ]
        for (action, expected) in rows {
            XCTAssertTrue(activity.begin(action))
            let label = try XCTUnwrap(activity.progress(for: id, refreshing: false))
            XCTAssertTrue(label.contains(expected))
            XCTAssertFalse(label.contains(id))
            XCTAssertFalse(label.contains("已送达"))
            XCTAssertNil(activity.progress(for: "different-row", refreshing: false))
            XCTAssertNil(activity.progress(for: "", refreshing: false))
            XCTAssertEqual(activity.fileTitle(refreshing: false), "发送到所选设备")
            XCTAssertEqual(activity.textTitle(refreshing: false), "发送文字到所选设备")
            activity.finish()
        }
    }

    func testQueuedTapNeverReplacesCurrentFeedback() {
        var activity = TransferActivity()
        XCTAssertTrue(activity.begin(.download(id)))
        for action in [TransferActivity.Action.download(id), .confirmSave(id), .sendFile, .sendText] {
            XCTAssertFalse(activity.begin(action))
            XCTAssertEqual(activity.progress(for: id, refreshing: false), "正在下载文件…")
        }
        activity.finish()
        XCTAssertFalse(activity.busy)
        XCTAssertTrue(activity.begin(.sendText))
        XCTAssertNil(activity.progress(for: id, refreshing: false))
    }

    func testFollowUpRefreshDoesNotContinueSendingOrConfirming() {
        var activity = TransferActivity()
        for action in [TransferActivity.Action.confirmSave(id), .sendFile, .sendText] {
            XCTAssertTrue(activity.begin(action))
            XCTAssertEqual(activity.fileTitle(refreshing: true), "发送到所选设备")
            XCTAssertEqual(activity.textTitle(refreshing: true), "发送文字到所选设备")
            XCTAssertNil(activity.progress(for: id, refreshing: true))
            XCTAssertTrue(activity.busy)
            XCTAssertFalse(activity.begin(.sendFile))
            activity.finish()
            XCTAssertEqual(activity, TransferActivity())
        }
    }
}

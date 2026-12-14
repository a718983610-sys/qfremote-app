import XCTest
import AppleClientServices

final class TransferTextDraftTests: XCTestCase {
    func testAcceptsExactLimitWithoutNormalizingOrSplittingGraphemes() {
        var draft = TransferTextDraft()
        let text = String(repeating: "👩🏽‍💻", count: 8188) + "e\u{301}\r\n中 "
        XCTAssertEqual(text.count, 8192)
        draft.paste([text])
        XCTAssertNil(draft.issue)
        XCTAssertEqual(Array(draft.readyText.utf8), Array(text.utf8))
    }

    func testRejectedPasteNeverReplacesDraftOrExposesOldTextAsReady() {
        var draft = TransferTextDraft()
        draft.edit("上一稿")
        let long = String(repeating: "界", count: 8193)
        for (values, reason): ([String], TransferTextDraft.Issue) in [
            ([], .empty), ([""], .empty), (["甲", "乙"], .multiple),
            (["", "乙"], .multiple), ([long], .tooLong)
        ] {
            draft.paste(values)
            XCTAssertEqual(draft.issue, reason)
            XCTAssertEqual(draft.text, "上一稿")
            XCTAssertTrue(draft.readyText.isEmpty)
            XCTAssertFalse(reason.message.contains("上一稿"))
            XCTAssertFalse(reason.message.contains("界"))
        }
    }

    func testUserCanChooseEarlierDraftOrReplaceItCompletely() {
        var draft = TransferTextDraft()
        draft.paste(["原稿"])
        draft.paste(["一", "二"])
        draft.edit("原稿")
        XCTAssertTrue(draft.readyText.isEmpty)
        draft.keepDraft()
        XCTAssertEqual(draft.readyText, "原稿")
        draft.paste([])
        draft.edit("修订稿")
        XCTAssertEqual(draft.readyText, "修订稿")
        draft.paste([""])
        draft.paste(["新稿\n"])
        XCTAssertEqual(draft.readyText, "新稿\n")
    }

    func testManualInputIsNotSilentlyCutToThePasteButtonLimit() {
        var draft = TransferTextDraft()
        let text = String(repeating: "a", count: 8193)
        draft.edit(text)
        XCTAssertEqual(draft.readyText, text)
        draft.edit("")
        draft.paste([text])
        XCTAssertEqual(draft.issue, .tooLong)
        XCTAssertTrue(draft.text.isEmpty)
        XCTAssertTrue(draft.readyText.isEmpty)
        XCTAssertTrue(draft.issue?.message.contains("8192") == true)
    }
}

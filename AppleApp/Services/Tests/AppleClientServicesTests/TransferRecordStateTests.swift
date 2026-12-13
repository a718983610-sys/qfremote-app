import XCTest
@testable import AppleClientServices

final class TransferRecordStateTests: XCTestCase {
    // Exercise the same JSON -> mapInbox -> record projection used by sent and inbox.
    private func item(_ status: String = "staged", downloaded: String = "null",
                      delivered: String = "null",
                      created: String = "1800000000000", expires: String = "1800086400000") throws -> TransferFileItem {
        let json = """
        {"ok":true,"files":[{"id":"fs_a","filename":"报告.pdf","toNode":"B",
         "status":"\(status)","size":1024,"createdAt":\(created),"expiresAt":\(expires),
         "downloadedAt":\(downloaded),"deliveredAt":\(delivered)}]}
        """
        return try XCTUnwrap(LiveTransferAPI.mapInbox(data: Data(json.utf8)).files.first)
    }

    func testRequestIsNotASavedCopyOrDelivery() throws {
        XCTAssertEqual(try item().statusText, "待接收")
        XCTAssertEqual(try item(downloaded: "1800000010000").statusText, "已请求下载，待回执")
        XCTAssertEqual(try item("expired", downloaded: "1800000010000").statusText, "已过期")
    }

    func testDeliveryRequiresEvidenceButAllowsLateAcknowledgement() throws {
        XCTAssertEqual(try item("delivered", downloaded: "1800086400000", delivered: "1800086700000").statusText,
                       "已送达")
        XCTAssertEqual(try item("delivered", downloaded: "1800000010000").statusText, "状态待核对")
        XCTAssertEqual(try item("delivered", delivered: "1800000030000").statusText, "已送达")
    }

    func testOldRowsWithoutDownloadFieldStillShowRecordedDelivery() throws {
        let row: [String: Any] = ["id": "old", "toNode": "B", "status": "delivered", "size": 1,
                                  "createdAt": 1_800_000_000_000, "expiresAt": 1_800_086_400_000,
                                  "deliveredAt": 1_800_000_010_000]
        XCTAssertEqual(try XCTUnwrap(LiveTransferAPI.mapFileItem(row)).statusText, "已送达")
    }

    func testInconsistentRecordIsNotDisplayedAsDelivered() throws {
        for (request, receipt) in [("1800000020000", "1800000019999"), ("1800086400001", "1800086400002"),
                                   ("1799999999999", "1800000020000"), ("null", "1799999999999")] {
            XCTAssertEqual(try item("delivered", downloaded: request, delivered: receipt).statusText, "状态待核对")
        }
        XCTAssertEqual(try item("staged", delivered: "1800000000010").statusText, "状态待核对")
        XCTAssertEqual(try item("expired", delivered: "1800000000010").statusText, "状态待核对")
        XCTAssertEqual(try item("pending_review").statusText, "状态待核对")
    }

    func testMalformedTimesNeverBecomeDownloadEvidence() throws {
        for value in ["true", "false", "0", "-1", "1800000010000.5", "253402300800000",
                      #""1800000020000""#, "{}", "[]"] {
            let record = try item(downloaded: value)
            XCTAssertNil(record.downloadedAt, value)
            XCTAssertEqual(record.statusText, "状态待核对", value)
            XCTAssertEqual(try item("delivered", downloaded: value, delivered: "1800000030000").statusText,
                           "状态待核对", value)
            XCTAssertEqual(try item("delivered", delivered: value).statusText, "状态待核对", value)
        }
    }

    func testMissingOrReversedLifetimeCannotConfirmStatus() throws {
        XCTAssertEqual(try item(created: "null").statusText, "状态待核对")
        XCTAssertEqual(try item(expires: "1800000000000").statusText, "状态待核对")
        XCTAssertEqual(try item("delivered", delivered: "1800000030000", created: "true").statusText, "状态待核对")
    }

    func testNonIntegralSizeNeverBecomesDeliveryEvidence() throws {
        for value: Any in [true, 0, -1, 1.9, "5000"] {
            let row: [String: Any] = ["id": "bad", "toNode": "B", "status": "delivered", "size": value,
                                      "createdAt": 1_800_000_000_000, "expiresAt": 1_800_086_400_000,
                                      "deliveredAt": 1_800_000_010_000]
            let record = try XCTUnwrap(LiveTransferAPI.mapFileItem(row))
            XCTAssertEqual(record.size, 0)
            XCTAssertEqual(record.statusText, "状态待核对")
        }
    }
}

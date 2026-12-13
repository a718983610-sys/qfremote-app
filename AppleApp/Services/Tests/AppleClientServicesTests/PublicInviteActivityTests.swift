import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import AppleClientServices

/// Local fixtures only. No URLSession task is resumed and no person is enrolled.
final class PublicInviteActivityTests: XCTestCase {
    private let beforeEnd = Date(timeIntervalSince1970: 1_800_000_000)
    private let open = #"{"ok":true,"state":"open","entranceVisible":true,"endInclusive":"2030-01-01","automaticExtension":false}"#

    private func decode(_ value: String, code: Int = 200, mime: String = "application/json; charset=utf-8",
                        age: String? = nil, url: URL = PublicInviteActivity.statusURL,
                        at date: Date? = nil) throws -> PublicInviteActivity {
        var headers = ["Content-Type": mime]
        headers["Age"] = age
        let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: code,
                                                     httpVersion: "HTTP/1.1", headerFields: headers))
        return PublicInviteActivity.decode(Data(value.utf8), response: response, now: date ?? beforeEnd)
    }

    func testOnlyFixedAnonymousUncachedGET() throws {
        let request = PublicInviteActivity.request()
        XCTAssertEqual(request.url?.absoluteString, "https://app.qfremote.top/growth/api/activity")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertNil(request.httpBody)
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertFalse(request.httpShouldHandleCookies)
        XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Cache-Control"), "no-cache, no-store")
        let config = PublicInviteActivity.configuration()
        XCTAssertNil(config.urlCache)
        XCTAssertNil(config.urlCredentialStorage)
        XCTAssertNil(config.httpCookieStorage)
        XCTAssertFalse(config.httpShouldSetCookies)
        XCTAssertEqual(config.requestCachePolicy, .reloadIgnoringLocalCacheData)
    }

    func testRedirectIsRejectedWithoutSendingAnyRequest() throws {
        let url = try XCTUnwrap(URL(string: "https://example.invalid/not-a-service"))
        let session = URLSession(configuration: PublicInviteActivity.configuration())
        let task = session.dataTask(with: url)
        defer { task.cancel(); session.invalidateAndCancel() }
        let redirect = try XCTUnwrap(HTTPURLResponse(url: PublicInviteActivity.statusURL, statusCode: 302,
                                                     httpVersion: "HTTP/1.1", headerFields: ["Location": url.absoluteString]))
        let decided = expectation(description: "Do not follow redirects")
        PublicInviteActivity.NoRedirect().urlSession(session, task: task, willPerformHTTPRedirection: redirect,
                                                     newRequest: URLRequest(url: url)) { next in
            XCTAssertNil(next)
            decided.fulfill()
        }
        wait(for: [decided], timeout: 1)
        XCTAssertEqual(task.state, .suspended)
    }

    func testServerContractAndUnavailableLedger() throws {
        XCTAssertEqual(try decode(open), .open)
        XCTAssertEqual(try decode(#"{"ok":true,"state":"not_launched","entranceVisible":false,"directAccessText":"活动已结束","endInclusive":"2030-01-01","automaticExtension":false}"#), .notLaunched)
        XCTAssertEqual(try decode(#"{"ok":true,"state":"ended","entranceVisible":false,"endInclusive":"2030-01-01","automaticExtension":false}"#), .ended)
        XCTAssertEqual(try decode(#"{"ok":false,"code":"GROWTH_UNAVAILABLE"}"#, code: 503), .unavailable)
    }

    func testRejectsContradictionsMalformedPayloadsAndUnapprovedExtension() throws {
        let invalid = [
            "{}", "<html></html>", String(repeating: " ", count: 16_384) + open,
            open.replacingOccurrences(of: "open", with: "preview"),
            open.replacingOccurrences(of: "open", with: "not_launched"),
            open.replacingOccurrences(of: "open", with: "ended"),
            open.replacingOccurrences(of: #""ok":true"#, with: #""ok":false"#),
            open.replacingOccurrences(of: #""entranceVisible":true"#, with: #""entranceVisible":false"#),
            open.replacingOccurrences(of: #""entranceVisible":true"#, with: #""entranceVisible":1"#),
            open.replacingOccurrences(of: "2030-01-01", with: "2030-01-02"),
            open.replacingOccurrences(of: "false", with: "true")
        ]
        for value in invalid { XCTAssertEqual(try decode(value), .unavailable) }
    }

    func testWrongStatusTypeOriginOrStaleReplyNeverOpensEntry() throws {
        for code in [204, 302, 401, 403, 404, 500, 503] {
            XCTAssertEqual(try decode(open, code: code), .unavailable)
        }
        XCTAssertEqual(try decode(open, mime: "text/html"), .unavailable)
        XCTAssertEqual(try decode(open, age: "12"), .unavailable)
        XCTAssertEqual(try decode(open, url: PublicInviteActivity.explanationURL), .unavailable)
        XCTAssertEqual(try decode(open, url: XCTUnwrap(URL(string: "https://example.invalid/growth/api/activity"))), .unavailable)
    }

    func testOpenMustBeRecheckedByAnExplicitTapBeforeViewingExplanation() {
        var ui = PublicInvitePresentation()
        let first = ui.generation
        XCTAssertEqual(ui.phase, .unknown)
        ui.requestExplanation()
        XCTAssertEqual(ui.generation, first)
        XCTAssertTrue(ui.begin(first, at: beforeEnd))
        XCTAssertEqual(ui.phase, .loading)
        XCTAssertFalse(ui.begin(first, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: first, at: beforeEnd))
        XCTAssertEqual(ui.phase, .open)
        ui.requestExplanation()
        let second = ui.generation
        XCTAssertNotEqual(first, second)
        XCTAssertTrue(ui.begin(second, at: beforeEnd))
        XCTAssertEqual(ui.finish(.open, ticket: second, at: beforeEnd)?.absoluteString,
                       "https://app.qfremote.top/growth/activity")
        XCTAssertNil(ui.finish(.open, ticket: second, at: beforeEnd))
    }

    func testClosedUnavailableAndEndedOnSecondCheckDoNotNavigate() {
        for (result, expected) in [(PublicInviteActivity.notLaunched, PublicInvitePresentation.Phase.notLaunched),
                                   (.unavailable, .unavailable), (.ended, .ended)] {
            var ui = PublicInvitePresentation()
            let first = ui.generation
            XCTAssertTrue(ui.begin(first, at: beforeEnd))
            XCTAssertNil(ui.finish(.open, ticket: first, at: beforeEnd))
            ui.requestExplanation()
            let next = ui.generation
            XCTAssertTrue(ui.begin(next, at: beforeEnd))
            XCTAssertNil(ui.finish(result, ticket: next, at: beforeEnd))
            XCTAssertEqual(ui.phase, expected)
        }
    }

    func testResetOnDisappearOrAccountChangeDropsOldCompletionAndTap() {
        var ui = PublicInvitePresentation()
        let first = ui.generation
        XCTAssertTrue(ui.begin(first, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: first, at: beforeEnd))
        ui.requestExplanation()
        let stale = ui.generation
        XCTAssertTrue(ui.begin(stale, at: beforeEnd))
        ui.reset()
        let fresh = ui.generation
        XCTAssertFalse(ui.begin(stale, at: beforeEnd))
        XCTAssertTrue(ui.begin(fresh, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: stale, at: beforeEnd))
        XCTAssertEqual(ui.phase, .loading)
        XCTAssertNil(ui.finish(.open, ticket: fresh, at: beforeEnd))
        ui.expire(stale, at: beforeEnd)
        XCTAssertEqual(ui.phase, .open)
        ui.expire(fresh, at: beforeEnd)
        XCTAssertEqual(ui.phase, .unknown)
    }

    func testBeijingHardStopWinsEvenDuringRecheck() throws {
        let cutoff = try XCTUnwrap(ISO8601DateFormatter().date(from: "2030-01-01T16:00:00Z"))
        XCTAssertEqual(ActivityAvailability.endExclusive, cutoff)
        XCTAssertEqual(try decode(open, at: cutoff.addingTimeInterval(-1)), .open)
        XCTAssertEqual(try decode(open, at: cutoff), .ended)
        var ui = PublicInvitePresentation()
        let first = ui.generation
        XCTAssertTrue(ui.begin(first, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: first, at: beforeEnd))
        ui.requestExplanation()
        let next = ui.generation
        XCTAssertTrue(ui.begin(next, at: cutoff.addingTimeInterval(-1)))
        XCTAssertNil(ui.finish(.open, ticket: next, at: cutoff))
        XCTAssertEqual(ui.phase, .ended)
        ui.reset()
        let after = ui.generation
        XCTAssertFalse(ui.begin(after, at: cutoff))
        XCTAssertEqual(ui.phase, .ended)
    }

    func testLateReplyCannotOpenExplanationEvenIfTimerHasNotRun() {
        var ui = PublicInvitePresentation()
        let first = ui.generation
        XCTAssertTrue(ui.begin(first, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: first, at: beforeEnd))
        ui.requestExplanation()
        let next = ui.generation
        XCTAssertTrue(ui.begin(next, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: next, at: beforeEnd.addingTimeInterval(16)))
        XCTAssertEqual(ui.phase, .unavailable)
    }

    private func requestSheet(at date: Date) -> PublicInvitePresentation {
        var ui = PublicInvitePresentation()
        let initial = ui.generation
        XCTAssertTrue(ui.begin(initial, at: date))
        XCTAssertNil(ui.finish(.open, ticket: initial, at: date))
        XCTAssertNil(ui.explanation)
        ui.requestExplanation()
        let recheck = ui.generation
        XCTAssertTrue(ui.begin(recheck, at: date))
        return ui
    }

    func testCurrentLoadingTimeoutIsIndependentOfTransportAndDropsLateOpen() throws {
        var ui = requestSheet(at: beforeEnd)
        let timeout = try XCTUnwrap(ui.expiry)
        XCTAssertEqual(timeout.date, beforeEnd.addingTimeInterval(16))
        ui.expireIfDue(timeout, at: beforeEnd.addingTimeInterval(15))
        XCTAssertEqual(ui.phase, .loading)
        let ticket = ui.generation
        ui.expireIfDue(timeout, at: timeout.date)
        XCTAssertEqual(ui.phase, .unavailable)
        XCTAssertNil(ui.expiry)
        XCTAssertNil(ui.finish(.open, ticket: ticket, at: timeout.date))
        XCTAssertNil(ui.explanation)
    }

    func testSheetAndStatusExpireTogetherWithoutAutomaticRecheck() throws {
        var ui = requestSheet(at: beforeEnd)
        let timeout = try XCTUnwrap(ui.expiry)
        let ticket = ui.generation
        let reply = beforeEnd.addingTimeInterval(1)
        XCTAssertNotNil(ui.finish(.open, ticket: ticket, at: reply))
        let deadline = try XCTUnwrap(ui.expiry)
        XCTAssertEqual(deadline.date, reply.addingTimeInterval(60))
        ui.expireIfDue(timeout, at: timeout.date)
        ui.expireIfDue(deadline, at: deadline.date.addingTimeInterval(-1))
        XCTAssertEqual(ui.explanation?.id, ticket)
        XCTAssertEqual(ui.explanation?.url, PublicInviteActivity.explanationURL)
        ui.expireIfDue(deadline, at: deadline.date)
        XCTAssertNil(ui.explanation)
        XCTAssertNil(ui.expiry)
        XCTAssertEqual(ui.phase, .unknown)
        XCTAssertEqual(ui.generation, ticket)
    }

    func testBeijingCutoffClosesLoadingAndAlreadyShownSheet() throws {
        let cutoff = try XCTUnwrap(ActivityAvailability.endExclusive)
        let start = cutoff.addingTimeInterval(-1)
        for showSheet in [false, true] {
            var ui = requestSheet(at: start)
            let ticket = ui.generation
            if showSheet { XCTAssertNotNil(ui.finish(.open, ticket: ticket, at: start)) }
            let deadline = try XCTUnwrap(ui.expiry)
            XCTAssertEqual(deadline.date, cutoff)
            ui.expireIfDue(deadline, at: cutoff)
            ui.dismissExplanation(ticket, at: cutoff)
            XCTAssertEqual(ui.phase, .ended)
            XCTAssertNil(ui.explanation)
            XCTAssertNil(ui.expiry)
            XCTAssertNil(ui.finish(.open, ticket: ticket, at: cutoff))
        }
    }

    func testResetClearsSheetAndOldDismissalAndTimerCannotInvalidateNewSheet() throws {
        var ui = requestSheet(at: beforeEnd)
        let previous = ui.generation
        XCTAssertNotNil(ui.finish(.open, ticket: previous, at: beforeEnd))
        let old = try XCTUnwrap(ui.expiry)
        ui.reset()
        XCTAssertNil(ui.expiry)
        XCTAssertNil(ui.explanation)
        let fresh = ui.generation
        XCTAssertTrue(ui.begin(fresh, at: beforeEnd))
        XCTAssertNil(ui.finish(.open, ticket: fresh, at: beforeEnd))
        ui.requestExplanation()
        let next = ui.generation
        XCTAssertTrue(ui.begin(next, at: beforeEnd))
        XCTAssertNotNil(ui.finish(.open, ticket: next, at: beforeEnd))
        ui.expireIfDue(old, at: old.date)
        ui.dismissExplanation(previous, at: beforeEnd)
        XCTAssertEqual(ui.explanation?.id, next)
        ui.dismissExplanation(next, at: beforeEnd)
        XCTAssertNil(ui.explanation)
        XCTAssertEqual(ui.phase, .unknown)
    }
}

import XCTest
@testable import AppleClientServices

final class RemoteEntryCheckTests: XCTestCase {
    private let me = #"{"ok":true,"username":"alice","webEnabled":false,"activeBan":null,"decision":{"username":"alice","allow":true,"code":"OK"}}"#
    private let a = #"{"name":"Desk","nodeid":"node//A$1","online":true,"stale":false}"#
    private let b = #"{"name":"Desk","nodeid":"node//B@2","online":true,"stale":false}"#

    private func rows(_ input: String, user: String = "alice") throws -> [LiveDevice] {
        let data = Data(#"{"ok":true,"user":"\#(user)","devices":[\#(input)]}"#.utf8)
        return try LiveDeviceAPI.devices(data, expectedUser: "alice")
    }

    func testOnlyCurrentServerSoftwareDecisionPermitsEntry() throws {
        func verify(_ input: String) throws {
            try RemoteEntryCheck.verifyAccount(Data(input.utf8), expectedUser: "alice")
        }
        try verify(me)
        try verify(me.replacingOccurrences(of: "\"allow\":true", with: "\"allow\":true,\"trial\":true"))
        for bad in [
            me.replacingOccurrences(of: "alice", with: "alice2"),
            me.replacingOccurrences(of: "\"allow\":true", with: "\"allow\":1"),
            me.replacingOccurrences(of: "\"allow\":true", with: "\"allow\":false"),
            me.replacingOccurrences(of: "\"allow\":true", with: "\"allow\":true,\"forceLogout\":true"),
            me.replacingOccurrences(of: "\"ok\":true", with: "\"ok\":true,\"forceLogout\":true"),
            me.replacingOccurrences(of: "\"ok\":true", with: "\"ok\":1"),
            me.replacingOccurrences(of: "null", with: "{}"),
            me.replacingOccurrences(of: "activeBan", with: "missing"),
            me.replacingOccurrences(of: "decision", with: "missing"),
            me.replacingOccurrences(of: "OK", with: "BAN_PERM"),
            me.replacingOccurrences(of: "OK", with: "G5")
        ] { XCTAssertThrowsError(try verify(bad)) }
    }

    func testStableNodeSurvivesReorderButSameNameCannotReplaceIt() throws {
        let selected = try rows("\(a),\(b)")[0]
        XCTAssertEqual(selected.nodeID, "A$1")
        try RemoteEntryCheck.verifyTarget(selected, in: rows("\(b),\(a)"))
        XCTAssertThrowsError(try RemoteEntryCheck.verifyTarget(selected, in: rows(b)))
        XCTAssertThrowsError(try RemoteEntryCheck.verifyTarget(selected, in: rows("")))
        XCTAssertThrowsError(try rows(a, user: "someoneElse"))
        XCTAssertThrowsError(try rows(a.replacingOccurrences(of: "true", with: "1")))
        XCTAssertThrowsError(try rows(a.replacingOccurrences(of: "name", with: "unknown")))
        for row in [a.replacingOccurrences(of: "true", with: "false"),
                    a.replacingOccurrences(of: "false", with: "true"),
                    a.replacingOccurrences(of: "Desk", with: "Other"),
                    a.replacingOccurrences(of: "stale", with: "notKnown"),
                    a.replacingOccurrences(of: "nodeid", with: "notKnown")] {
            XCTAssertThrowsError(try RemoteEntryCheck.verifyTarget(selected, in: rows(row)))
        }
    }

    func testExactDocumentChecksMainActionResponseAndFinish() throws {
        let url = try XCTUnwrap(LiveDeviceAPI.sessionURL(nodeID: "node//A$1"))
        func matches(_ string: String) -> Bool {
            RemoteEntryCheck.matchesDocument(URL(string: string), expected: url)
        }
        XCTAssertTrue(matches(url.absoluteString))
        XCTAssertTrue(matches("https://app.qfremote.top:443/console-engine/?viewmode=11&node=A$1&qfm=frame&hide=31"))
        for bad in ["about:blank", "data:text/html,hello", "blob:https://app.qfremote.top/blob",
                    url.absoluteString + "#node=B", url.absoluteString + "&node=A%241",
                    url.absoluteString.replacingOccurrences(of: "A%241", with: "B"),
                    url.absoluteString.replacingOccurrences(of: "https:", with: "http:"),
                    url.absoluteString.replacingOccurrences(of: "https://", with: "https://alice@"),
                    url.absoluteString.replacingOccurrences(of: ".top/", with: ".top:8080/"),
                    url.absoluteString.replacingOccurrences(of: "console-engine", with: "login"),
                    url.absoluteString.replacingOccurrences(of: "viewmode=11", with: "viewmode=12")] {
            XCTAssertFalse(matches(bad))
        }
        for invalid in ["node//", "bad id", "node//node//bad", "?node=two", "bad%2Fid", "bad\n"] {
            XCTAssertNil(LiveDeviceAPI.sessionURL(nodeID: invalid))
        }
    }

    @MainActor func testManualAttemptReadsOnlyTheCurrentAccountAndStatsInOrder() async throws {
        let selected = try rows(a)[0]
        let stats = Data(#"{"ok":true,"user":"alice","devices":[\#(a)]}"#.utf8)
        for stopAfter in 0...3 {
            var paths: [String] = []
            do {
                try await RemoteEntryCheck.recheck(selected, expectedUser: "alice",
                                                   continuing: { paths.count < stopAfter }) { path in
                    paths.append(path)
                    return path == "/license/api/me" ? Data(self.me.utf8) : stats
                }
                XCTAssertEqual(stopAfter, 3)
            } catch is CancellationError {
                XCTAssertLessThan(stopAfter, 3)
            }
            XCTAssertEqual(paths, Array(["/license/api/me", "/home/api/stats"].prefix(stopAfter)))
        }
        var denied: [String] = []
        do {
            try await RemoteEntryCheck.recheck(selected, expectedUser: "alice", continuing: { true }) { path in
                denied.append(path)
                return Data(self.me.replacingOccurrences(of: "OK", with: "G5").utf8)
            }
            XCTFail("Expired access must not proceed to device lookup")
        } catch {
            XCTAssertEqual(error as? RemoteEntryIssue, .expired)
        }
        XCTAssertEqual(denied, ["/license/api/me"])
    }
}

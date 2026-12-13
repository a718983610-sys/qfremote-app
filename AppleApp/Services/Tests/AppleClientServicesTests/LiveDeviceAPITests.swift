import XCTest
@testable import AppleClientServices

final class LiveDeviceAPITests: XCTestCase {
    func testParseStats() throws {
        let json = """
        {"ok":true,"user":"alice","devices":[
          {"name":" 台式机 ","os":"Windows","group":"家里","online":true},
          {"name":"笔记本","os":"Windows","group":"","online":false},
          {"name":"","os":"x","group":"","online":true},
          {"os":"无名","online":true}
        ]}
        """
        let items = try LiveDeviceAPI.parseStats(Data(json.utf8))
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items[0], LiveStatsItem(name: "台式机", os: "Windows", group: "家里", online: true))
        XCTAssertFalse(items[1].online)
    }

    func testParseStatsRejectsNotOkAndNullDevices() {
        XCTAssertThrowsError(try LiveDeviceAPI.parseStats(Data(#"{"ok":false,"devices":[]}"#.utf8)))
        XCTAssertThrowsError(try LiveDeviceAPI.parseStats(Data(#"{"ok":true,"devices":null}"#.utf8)))
        XCTAssertThrowsError(try LiveDeviceAPI.parseStats(Data("garbage".utf8)))
        XCTAssertNoThrow(try LiveDeviceAPI.parseStats(Data(#"{"ok":true,"devices":[]}"#.utf8)))
    }

    func testParseResolveVariants() throws {
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"ok":true,"nodeid":"node//abc$1","online":true}"#.utf8)),
                       .resolved(nodeID: "abc$1", online: true))
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"ok":false,"code":"OFFLINE","nodeid":"xyz"}"#.utf8)),
                       .offline(nodeID: "xyz"))
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"code":"AMBIGUOUS","candidates":[{"nodeid":"a","online":true},{"nodeid":"node//b","online":false}]}"#.utf8)),
                       .ambiguous(candidates: [LiveResolveCandidate(nodeID: "a", online: true),
                                               LiveResolveCandidate(nodeID: "b", online: false)]))
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"code":"NOT_FOUND"}"#.utf8)), .unresolved)
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"code":"TIMEOUT"}"#.utf8)), .unresolved)
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"ok":true}"#.utf8)), .unresolved)
        XCTAssertEqual(try LiveDeviceAPI.parseResolve(Data(#"{"code":"AMBIGUOUS","candidates":[{"online":true}]}"#.utf8)), .unresolved)
        XCTAssertThrowsError(try LiveDeviceAPI.parseResolve(Data("[]".utf8)))
    }

    func testPairSameNameByOnlineAndUnresolvedKept() {
        let items = [
            LiveStatsItem(name: "电脑", os: "Win", group: "", online: false),
            LiveStatsItem(name: "电脑", os: "Win", group: "", online: true),
            LiveStatsItem(name: "幽灵", os: "", group: "", online: true),
        ]
        let resolved: [String: LiveResolveResult] = [
            "电脑": .ambiguous(candidates: [LiveResolveCandidate(nodeID: "on1", online: true),
                                           LiveResolveCandidate(nodeID: "off1", online: false)]),
            "幽灵": .unresolved,
        ]
        let devices = LiveDeviceAPI.pair(items: items, resolvedByName: resolved)
        XCTAssertEqual(devices.count, 3)
        XCTAssertEqual(devices[0].nodeID, "off1")
        XCTAssertEqual(devices[1].nodeID, "on1")
        XCTAssertTrue(devices[1].canConnect)
        XCTAssertNil(devices[2].nodeID)
        XCTAssertFalse(devices[2].canConnect)
        XCTAssertEqual(Set(devices.map(\.id)).count, 3)
    }

    func testPairDedupesNodeID() {
        let items = [LiveStatsItem(name: "甲", os: "", group: "", online: true),
                     LiveStatsItem(name: "乙", os: "", group: "", online: true)]
        let resolved: [String: LiveResolveResult] = [
            "甲": .resolved(nodeID: "same", online: true),
            "乙": .resolved(nodeID: "same", online: true),
        ]
        XCTAssertEqual(LiveDeviceAPI.pair(items: items, resolvedByName: resolved).count, 1)
    }

    func testSessionURL() {
        XCTAssertEqual(LiveDeviceAPI.sessionURL(nodeID: "node//abc$DEF")?.absoluteString,
                       "https://app.qfremote.top/console-engine/?node=abc%24DEF&viewmode=11&qfm=frame&hide=31")
        XCTAssertNil(LiveDeviceAPI.sessionURL(nodeID: "  "))
        XCTAssertNil(LiveDeviceAPI.sessionURL(nodeID: "node//"))
    }

    func testCookiePairsAndResolvePath() {
        XCTAssertEqual(LiveDeviceAPI.cookiePairs("sid=abc=def; theme=dark; bad; =noname"),
                       [LiveCookiePair(name: "sid", value: "abc=def"),
                        LiveCookiePair(name: "theme", value: "dark")])
        XCTAssertEqual(LiveDeviceAPI.resolvePath(name: "台式机 A"),
                       "/api/device/resolve?name=%E5%8F%B0%E5%BC%8F%E6%9C%BA%20A")
    }

    func testBareNodeID() {
        XCTAssertEqual(LiveHTTP.bareNodeID("node//abc"), "abc")
        XCTAssertEqual(LiveHTTP.bareNodeID("node/abc"), "abc")
        XCTAssertEqual(LiveHTTP.bareNodeID("abc"), "abc")
    }
}

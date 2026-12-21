import XCTest
@testable import AppleClientServices
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class ProductNativeGatewayTests: XCTestCase {
    typealias E = ProductNativeEndpoint

    @MainActor func testOpeningAndReselectingUseNewNativeRequestsAndNoWireContinuity() async throws {
        let helper=NativeEndpointExample()
        let target=E.Target.production(.ios)
        let login=try Login(helper,target)
        var sent:[String]=[], nonces=Set<String>()
        let closures=NativeFixtureCounter(), releases=NativeFixtureCounter()
        let gateway=ProductNativeHTTPSGateway(target:target,login:login,sha256:helper.sha,wall:{ helper.now }) { request in
            XCTAssertEqual(request.target.endpoint,request.urlRequest.url)
            XCTAssertTrue(nonces.insert(request.nonce).inserted)
            XCTAssertNil(request.urlRequest.value(forHTTPHeaderField:"X-QFR-View-Continuity"))
            let json=String(decoding:request.urlRequest.httpBody!,as:UTF8.self)
            sent.append(json)
            if case .view=request.action {
                return .fixture(helper.response(target,E.raster),Data([81,70,86,49,0,0,0,0,0,0,0,1,0,0,0,1,0,0,0,1,9,8,7,255]),
                    start:{ releases.increment() },close:{ closures.increment() })
            }
            let metadata=try Self.metadata(helper, request:request)
            return .fixture(helper.response(target,E.json),metadata)
        }
        let rows=try await gateway.verifiedDevices()
        XCTAssertEqual(rows.map(\.id),["pc-2"])
        XCTAssertEqual(rows.first?.scope.loginGeneration,"login-2:7")
        let scope=try XCTUnwrap(rows.first?.scope)
        let first=try await gateway.open(scope,continuity:nil)
        let old=try XCTUnwrap(first.receipt.proof)
        var decoder=ProductNativeWire.Decoder(), count=0
        for try await bytes in first.bytes { count+=try decoder.append(bytes).count }
        XCTAssertEqual(count,1)
        first.close()
        let fresh=try await gateway.open(scope,continuity:old)
        XCTAssertNotEqual(first.receipt.mediaID,fresh.receipt.mediaID)
        fresh.close()
        do { _=try await gateway.open(scope,continuity:old); XCTFail("consumed local intent") } catch {}
        gateway.invalidateIntent()
        let after=try XCTUnwrap(fresh.receipt.proof)
        do { _=try await gateway.open(scope,continuity:after); XCTFail("stopped local intent") } catch {}
        XCTAssertEqual(closures.value,2)
        XCTAssertEqual(releases.value,2)
        XCTAssertEqual(sent.filter{$0.contains("\"view\"")}.count,2)
        XCTAssertEqual(sent.filter{$0.contains("\"revalidate\"")}.count,4)
    }

    @MainActor func testRevisionChangedAfterMediaHeadersGetsNoBodyAndCloses() async throws {
        let helper=NativeEndpointExample()
        let target=E.Target.production(.ios)
        let login=try Login(helper,target)
        var hasMedia=false
        let started=NativeFixtureCounter(),closed=NativeFixtureCounter()
        let gateway=ProductNativeHTTPSGateway(target:target,login:login,sha256:helper.sha,wall:{ helper.now }) { req in
            if case .view=req.action {
                hasMedia=true
                return .fixture(helper.response(target,E.raster),Data(),start:{started.increment()},close:{closed.increment()})
            }
            return .fixture(helper.response(target,E.json),try Self.metadata(helper,request:req,
                revision:hasMedia ? "4.5.1.8" : "4.5.0.8"))
        }
        let rows=try await gateway.verifiedDevices()
        do { _=try await gateway.open(rows[0].scope,continuity:nil); XCTFail("scope changed") } catch {}
        XCTAssertTrue(hasMedia)
        XCTAssertEqual(started.value,0)
        XCTAssertEqual(closed.value,1)
    }

    @MainActor func testLaterPageTimeoutRequiresACompleteFreshDirectoryRetry() async throws {
        try await checkFreshDirectoryAfterNetworkFailure(.timedOut, ProductDirectoryFeedback.timedOut.message)
    }

    @MainActor func testLaterPageConnectionLossRequiresACompleteFreshDirectoryRetry() async throws {
        try await checkFreshDirectoryAfterNetworkFailure(.networkConnectionLost,
            "核对设备时网络不可用或连接已中断。请检查网络后，手动重新核对。 核对完成前，此页不显示设备列表；这不代表设备已被删除或解绑。")
    }

    @MainActor private func checkFreshDirectoryAfterNetworkFailure(
        _ code: URLError.Code, _ expectedMessage: String
    ) async throws {
        let helper = NativeEndpointExample()
        let target = E.Target.production(.ios)
        let login = try Login(helper, target)
        var events: [String] = [], failOnce = true
        let gateway = ProductNativeHTTPSGateway(target: target, login: login, sha256: helper.sha,
                                                wall: { helper.now }) { req in
            let payload = try Self.metadata(helper, request: req)
            guard case .directory(let after) = req.action else {
                events.append("identify")
                return .fixture(helper.response(target, E.json), payload)
            }
            events.append(after ?? "first")
            var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: Any])
            let prototype = try XCTUnwrap((fields["devices"] as? [[String: Any]])?.first)
            if after == nil {
                fields["devices"] = (1...32).map {
                    prototype.merging(["id": String(format: "pc-%02d", $0)]) { _, new in new }
                }
                fields["nextAfter"] = "pc-32"
            } else {
                XCTAssertEqual(after, "pc-32")
                if failOnce {
                    failOnce = false
                    throw URLError(code)
                }
                fields["devices"] = [prototype.merging(["id": "pc-33"]) { _, new in new }]
            }
            return .fixture(helper.response(target, E.json), try JSONSerialization.data(withJSONObject: fields))
        }
        do {
            _ = try await gateway.verifiedDevices()
            XCTFail("a partial directory must not be returned as available")
        } catch {
            XCTAssertEqual(ProductDirectoryFeedback.afterDirectoryFailure(error).message, expectedMessage)
        }
        let rows = try await gateway.verifiedDevices()
        XCTAssertEqual(rows.count, 33)
        XCTAssertEqual(rows.last?.id, "pc-33")
        XCTAssertEqual(events, ["identify", "first", "pc-32", "identify", "first", "pc-32"])
    }

    @MainActor private final class Login: ProductNativeLoginProvider {
        var currentIdentity:E.Identity?
        let c:ProductNativeCredentials
        init(_ h:NativeEndpointExample,_ t:E.Target) throws {
            currentIdentity=h.identity
            c=try .init(ticket:h.credentials(t),signProof:{ _ in Data(repeating:4,count:64) })
        }
        func freshCredentials(for target:E.Target) async throws -> ProductNativeCredentials { c }
    }

    @MainActor private static func metadata(_ h:NativeEndpointExample,request:E.Request,revision:String="4.5.0.8") throws -> Data {
        var fields:[String:Any] = ["ok":true,"schema":"qfr.product-native.v1","audience":"qfr.product-native.readonly.v1",
            "channel":"software","request_nonce":request.nonce,"view_available":true,
            "login":["account_id":"acct-1","login_id":"login-2","login_generation":7,"expires_at_ms":1780000160000]]
        let selected:[String:Any] = ["id":"pc-2","binding_revision":2,"access_revision":revision,"valid_until_unix":1780000150]
        if case .directory=request.action {
            fields["devices"]=[selected.merging(["name":"Approved machine","platform":"Windows","online":true,"busy":false]) { l,_ in l }]
            fields["nextAfter"]=NSNull()
        }
        if case .revalidate=request.action { fields["device"]=selected }
        return try JSONSerialization.data(withJSONObject:fields)
    }
}


private final class NativeFixtureCounter: @unchecked Sendable {
    private let lock=NSLock()
    private var n=0
    func increment() { lock.lock(); defer { lock.unlock() }; n+=1 }
    var value:Int { lock.lock(); defer { lock.unlock() }; return n }
}

private extension NativeHTTPSReply {
    static func fixture(_ response:HTTPURLResponse,_ data:Data,start:@escaping @Sendable ()->Void={},
                        close:@escaping @Sendable ()->Void={}) -> Self {
        .init(response:response,bytes:.init { $0.yield(data);$0.finish() },start:start,close:close)
    }
}

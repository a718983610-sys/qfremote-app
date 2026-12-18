import XCTest
@testable import AppleClientServices
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class ProductNativeEndpointTests: XCTestCase {
    typealias E = ProductNativeEndpoint
    let h=NativeEndpointExample()
    var now:UInt64 { h.now }
    var identity:E.Identity { h.identity }
    var sha:@Sendable (Data)->Data { h.sha }

    func testExactNativeRequestAndProofPreimage() throws {
        let env = E.Target.production(.ios)
        let ticket = try h.credentials(env)
        var signed = Data()
        let request = try E.makeRequest(.revalidate("pc-2"), target:env, ticket:ticket,
            current:identity, now:now, randomness:Data(repeating:0xa1,count:32), sha256:sha) {
            signed=$0; return Data(repeating:0x4d,count:64)
        }
        XCTAssertEqual(request.urlRequest.url?.absoluteString,"https://app.qfremote.top/license/api/qfcore/native/v1")
        XCTAssertEqual(request.urlRequest.httpMethod,"POST")
        XCTAssertEqual(request.urlRequest.httpBody,Data(#"{"action":"revalidate","deviceId":"pc-2"}"#.utf8))
        XCTAssertEqual(request.urlRequest.value(forHTTPHeaderField:"Authorization"),"QFRNative1 " + ticket.compact)
        XCTAssertEqual(request.urlRequest.value(forHTTPHeaderField:"X-QFR-Native-Proof"),
            "v1.\(request.nonce).\(now).\(E.base64URL(Data(repeating:0x4d,count:64)))")
        XCTAssertEqual(String(decoding:signed,as:UTF8.self),[
            "qfr.native-request/1", "https://app.qfremote.top", "/license/api/qfcore/native/v1", "POST",
            E.hex(sha(Data(ticket.compact.utf8))), E.hex(sha(request.urlRequest.httpBody!)), request.nonce, "\(now)", ""
        ].joined(separator:"\n"))
        for name in ["Origin", "Referer", "Cookie", "X-QFR-View-Continuity", "X-Forwarded-Proto", "Sec-Fetch-Site"] {
            XCTAssertNil(request.urlRequest.value(forHTTPHeaderField:name))
        }
    }

    func testWrongAppKeyAccountTicketTimeOrActionDoesNotSign() throws {
        let env = E.Target.production(.ios)
        let ticket = try h.credentials(env)
        var calls = 0
        func run(_ action:E.Action,_ valid:E.Ticket,_ who:E.Identity,_ stamp:UInt64) {
            XCTAssertThrowsError(try E.makeRequest(action,target:env,ticket:valid,current:who,now:stamp,
                randomness:Data(repeating:0xa1,count:32),sha256:sha) { _ in
                calls+=1; return Data(repeating:1,count:64)
            })
        }
        run(.view("../pc-2"),ticket,identity,now)
        run(.view("pc-2"),ticket,.init(accountID:"acct-1",loginID:"other",generation:7),now)
        run(.view("pc-2"),ticket,identity,now+61)
        run(.view("pc-2"),try h.credentials(.production(.ipados)),identity,now)
        run(.directory(after:"constructor"),ticket,identity,now)
        run(.identify,.init(compact:ticket.compact,publicKeySPKI:Data([3])),identity,now)
        XCTAssertEqual(calls,0)
    }

    func testRevalidateRejectsNonceLoginRevisionExpiryAndFormerView() throws {
        let env = E.Target.production(.ios)
        let ticket = try h.credentials(env)
        let r = try E.makeRequest(.revalidate("pc-2"),target:env,ticket:ticket,current:identity,now:now,
            randomness:Data(repeating:0xa1,count:32),sha256:sha) { _ in Data(repeating:2,count:64) }
        let expect = E.scope(identity:identity,device:"pc-2",binding:2,revision:"4.5.0.8")
        func body(nonce:String,login:String="login-2",revision:String="4.5.0.8",until:UInt64=1780000150,
                  device:String="pc-2") throws -> Data {
            try JSONSerialization.data(withJSONObject:["ok":true,"schema":"qfr.product-native.v1",
                "audience":"qfr.product-native.readonly.v1","channel":"software","request_nonce":nonce,
                "login":["account_id":"acct-1","login_id":login,"login_generation":7,"expires_at_ms":1780000160000],
                "view_available":true,"device":["id":device,"binding_revision":2,
                    "access_revision":revision,"valid_until_unix":until]])
        }
        let reply = try E.metadata(h.response(env, "application/json; charset=utf-8"), payload:body(nonce:r.nonce),
                                   request:r, wallNow:now)
        XCTAssertEqual(try reply.lease(identity:identity, expected:expect, wallNow:now).scope,expect)
        for broken in [try body(nonce:String(repeating:"b",count:64)), try body(nonce:r.nonce,login:"old"),
                       try body(nonce:r.nonce,revision:"4.5"), try body(nonce:r.nonce,device:"pc-3"),
                       try body(nonce:r.nonce,until:now+70), try body(nonce:r.nonce,revision:"4.5.1.8")] {
            XCTAssertThrowsError(try E.metadata(h.response(env, "application/json; charset=utf-8"),payload:broken,
                request:r,wallNow:now).lease(identity:identity,expected:expect,wallNow:now))
        }
        XCTAssertThrowsError(try E.checkResponse(h.response(env,"application/vnd.qfr.view-rgba.v1",path:"/license/api/qfcore/view"),
            target:env,mime:"application/vnd.qfr.view-rgba.v1"))
        for name in ["Set-Cookie","X-QFR-View-Continuity","Content-Encoding"] {
            XCTAssertThrowsError(try E.checkResponse(h.response(env,"application/vnd.qfr.view-rgba.v1",extra:[name:"bad"]),
                target:env,mime:"application/vnd.qfr.view-rgba.v1"))
        }
    }

}

struct NativeEndpointExample {
    typealias E=ProductNativeEndpoint
    let now: UInt64=1780000100
    let identity=E.Identity(accountID:"acct-1",loginID:"login-2",generation:7)
    let sha: @Sendable (Data)->Data = { Data(repeating: UInt8($0.count % 256),count:32) }
    func credentials(_ target:E.Target) throws -> E.Ticket {
        let point = Data([0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,
                          0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00,0x04] + Array(repeating:3,count:64))
        let payload:[String:Any] = ["schema":"qfr.native-session.v1", "audience":"qfr.product-native.readonly.v1",
            "issuer":"issuer-real-test", "deployment":"private-test", "origin":target.origin, "channel":"software",
            "purpose":"readonly", "application":target.application.rawValue,"token_id":String(repeating:"1",count:64),
            "session_hash":String(repeating:"2",count:64),"account_id":"acct-1","login_id":"login-2",
            "login_generation":7,"issued_at_unix":now-5,"expires_at_unix":now+60,"proof_key":E.base64URL(point)]
        let bytes=try JSONSerialization.data(withJSONObject:payload,options:[.sortedKeys,.withoutEscapingSlashes])
        return .init(compact:E.base64URL(bytes)+"."+E.base64URL(Data(repeating:5,count:64)),publicKeySPKI:point)
    }

    func response(_ target:E.Target,_ mime:String,path:String=E.path,extra:[String:String]=[:]) -> HTTPURLResponse {
        HTTPURLResponse(url:URL(string:target.origin+path)!,statusCode:200,httpVersion:"HTTP/1.1",headerFields:
            ["Content-Type":mime,"Cache-Control":"no-store, private","Cross-Origin-Resource-Policy":"same-origin",
             "X-Content-Type-Options":"nosniff"].merging(extra) { _, rhs in rhs })!
    }
}

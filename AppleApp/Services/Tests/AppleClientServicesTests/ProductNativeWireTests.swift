import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import AppleClientServices

final class ProductNativeWireTests: XCTestCase {
    private let endpoint = URL(string: "https://app.qfremote.top/license/api/qfcore/native/v1")!
    private func fixture(_ seq: UInt64 = 1, width: UInt32 = 1, height: UInt32 = 1) -> Data {
        var out = Data("QFV1".utf8)
        for value in [seq] {
            for k in (0..<8).reversed() { out.append(UInt8(truncatingIfNeeded: value >> (8*k))) }
        }
        for value in [width,height] {
            for k in (0..<4).reversed() { out.append(UInt8(truncatingIfNeeded: value >> (8*k))) }
        }
        out.append(contentsOf: [127,4,198,255])
        return out
    }
    func testSplitAndCoalescedFrames() throws {
        var r = ProductNativeWire.Decoder()
        let data = fixture()
        XCTAssertTrue(try r.append(Data(data.prefix(10))).isEmpty)
        let frames = try r.append(Data(data.dropFirst(10)) + fixture(2))
        XCTAssertEqual(frames.map(\.sequence), [1,2])
        XCTAssertEqual(frames.last?.rgba,Data([127,4,198,255]))
        XCTAssertNoThrow(try r.finish())
    }
    func testMalformedOversizeSequenceAndTruncationTerminate() throws {
        for bad in [fixture(0), fixture(width:961), fixture(height:541),
                    Data("NOPE".utf8)+fixture().dropFirst(4), fixture(UInt64.max)] {
            var r = ProductNativeWire.Decoder()
            XCTAssertThrowsError(try r.append(bad))
            XCTAssertThrowsError(try r.append(fixture()))
        }
        var seq = ProductNativeWire.Decoder()
        _ = try seq.append(fixture(2))
        XCTAssertThrowsError(try seq.append(fixture(2)))
        var truncated = ProductNativeWire.Decoder()
        _ = try truncated.append(Data(fixture().dropLast()))
        XCTAssertThrowsError(try truncated.finish())
    }
}

private final class MockNativeHTTPS: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.scheme == "https" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard request.httpMethod=="POST",request.url?.path==ProductNativeEndpoint.path,
              request.value(forHTTPHeaderField:"Cookie")==nil,request.value(forHTTPHeaderField:"Origin")==nil else {
            client?.urlProtocol(self,didFailWithError:URLError(.unsupportedURL));return
        }
        let h=NativeEndpointExample()
        let http=h.response(.production(.ios),ProductNativeEndpoint.raster)
        client?.urlProtocol(self,didReceive:http,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:Data([81,70,86,49,0,0,0,0,0,0,0,1,0,0,0,1,0,0,0,1,4,5,6,255]))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

extension ProductNativeWireTests {
    func testHTTPSURLSessionFixtureFeedsTheActualDecoder() async throws {
        // This URLProtocol reply runs the production URLSession delegate but no TLS connection.
        var request=URLRequest(url:endpoint,cachePolicy:.reloadIgnoringLocalCacheData)
        request.httpMethod="POST";request.httpShouldHandleCookies=false
        let reply=try await NativeHTTPSExchange.send(request,protocolClasses:[MockNativeHTTPS.self])
        defer { reply.close() }
        try ProductNativeEndpoint.checkResponse(reply.response,target:.production(.ios),mime:ProductNativeEndpoint.raster)
        reply.start()
        var decoder=ProductNativeWire.Decoder(), pixels:[Data]=[]
        for try await piece in reply.bytes { pixels += try decoder.append(piece).map(\.rgba) }
        XCTAssertEqual(pixels,[Data([4,5,6,255])])
        XCTAssertNoThrow(try decoder.finish())
    }

    @MainActor func testVerifiedChannelStopsOnce() async throws {
        let scope=ProductViewForeground.Scope(accountID:"acct",loginGeneration:"login",deviceID:"device",
            bindingRevision:"bound",accessRevision:"view-only")
        let expiry=ContinuousClock().now.advanced(by:.seconds(30))
        let proof=try XCTUnwrap(ProductViewForeground.Proof(bytes:[1],expiresAt:expiry))
        var closed=0
        let channel=ProductNativeReadOnlyChannel(lease:.init(scope:scope,expiresAt:expiry),proof:proof,
            bytes:.init{ $0.finish() },close:{ closed+=1 })
        XCTAssertEqual(channel.receipt.scope,scope)
        channel.close();channel.close()
        XCTAssertEqual(closed,1)
    }
}

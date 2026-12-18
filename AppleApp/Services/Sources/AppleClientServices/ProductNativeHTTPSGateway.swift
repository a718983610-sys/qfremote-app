import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(CryptoKit)
import CryptoKit
#endif

/// Only an enrolled native login service may implement this. `currentIdentity`
/// must drop/change synchronously for sign-out, revocation or an account switch.
/// Do not reuse names, browser cookies or the old ShortCredential here.
@MainActor public protocol ProductNativeLoginProvider: AnyObject {
    var currentIdentity: ProductNativeEndpoint.Identity? { get }
    func freshCredentials(for target:ProductNativeEndpoint.Target) async throws -> ProductNativeCredentials
}

/// One freshly obtained short ticket and its App-owned P‑256 key's signing port.
/// The key is never requested/exported by this adapter. The signing port must
/// hash the message once with SHA‑256 and return the 64-byte IEEE P1363 signature.
@MainActor public struct ProductNativeCredentials {
    let ticket: ProductNativeEndpoint.Ticket
    let signProof: (Data)throws->Data
    public init(ticket:ProductNativeEndpoint.Ticket,signProof:@escaping (Data)throws->Data) {
        self.ticket=ticket;self.signProof=signProof
    }
}

/// The trusted SwiftUI app root may provide this after genuine native enrollment.
/// No deployment or legacy caller supplies it in this candidate. Only the fixed
/// origin is exposed here; there is no preference, URL, cookie or fixture dial.
@MainActor public final class ProductNativeBootstrap {
    public let gateway: (any ProductNativeReadOnlyGateway)?
    public init(application:ProductNativeEndpoint.Application,login:any ProductNativeLoginProvider) {
        #if canImport(CryptoKit)
        self.gateway=ProductNativeHTTPSGateway(target:.production(application),login:login,
            sha256:{ Data(SHA256.hash(data:$0)) },send:{ try await NativeHTTPSExchange.send($0.urlRequest) })
        #else
        self.gateway=nil
        #endif
    }
}

struct NativeHTTPSReply: Sendable {
    let response: HTTPURLResponse
    let bytes: AsyncThrowingStream<Data,Error>
    let start: @Sendable ()->Void
    let close: @Sendable ()->Void
}

@MainActor final class ProductNativeHTTPSGateway: ProductNativeReadOnlyGateway {
    typealias E=ProductNativeEndpoint
    private let target:E.Target, login:any ProductNativeLoginProvider
    private let sha256:@Sendable (Data)->Data
    private let send:(E.Request) async throws -> NativeHTTPSReply
    private let wall:()->UInt64
    private var epoch=UUID()
    private var intent:(scope:ProductViewForeground.Scope,bytes:Data,expires:ContinuousClock.Instant)?
    var origin:URL { URL(string:target.origin)! }

    init(target:E.Target,login:any ProductNativeLoginProvider,sha256:@escaping @Sendable (Data)->Data,
         wall:@escaping ()->UInt64 = { UInt64(max(0,Date().timeIntervalSince1970)) },
         send:@escaping (E.Request) async throws -> NativeHTTPSReply) {
        self.target=target;self.login=login;self.sha256=sha256;self.wall=wall;self.send=send
    }
    func isCurrent(_ scope:ProductViewForeground.Scope)->Bool {
        guard let who=login.currentIdentity,who.valid else { return false }
        return who.accountID==scope.accountID && who.generationScope==scope.loginGeneration
    }
    func invalidateIntent() { epoch=UUID();intent=nil }

    private func request(_ action:E.Action,for who:E.Identity,epoch captured:UUID) async throws -> E.Request {
        guard login.currentIdentity==who,epoch==captured else { throw ProductNativeWire.Failure.notAdmitted }
        let signed=try await login.freshCredentials(for:target)
        try Task.checkCancellation()
        guard login.currentIdentity==who,epoch==captured else { throw ProductNativeWire.Failure.notAdmitted }
        return try E.makeRequest(action,target:target,ticket:signed.ticket,current:who,now:wall(),
                                 randomness:Self.random32(),sha256:sha256,sign:signed.signProof)
    }
    private static func random32()->Data {
        var random=SystemRandomNumberGenerator()
        return Data((0..<32).map { _ in UInt8.random(in:.min ... .max,using:&random) })
    }
    private func matched(_ req:E.Request,epoch captured:UUID) throws {
        try Task.checkCancellation()
        guard login.currentIdentity==req.identity, epoch==captured, req.expires>wall()
        else { throw ProductNativeWire.Failure.notAdmitted }
    }
    private func read(_ action:E.Action,for who:E.Identity,epoch captured:UUID) async throws -> E.Metadata {
        let req=try await request(action,for:who,epoch:captured)
        let reply=try await send(req)
        return try await withTaskCancellationHandler {
            defer { reply.close() }
            try matched(req,epoch:captured)
            try E.checkResponse(reply.response,target:target,mime:E.json)
            reply.start()
            var payload=Data()
            for try await data in reply.bytes {
                try matched(req,epoch:captured)
                guard data.count<=64*1024-payload.count else { throw ProductNativeWire.Failure.notAdmitted }
                payload.append(data)
            }
            try matched(req,epoch:captured)
            return try E.metadata(reply.response,payload:payload,request:req,wallNow:wall())
        } onCancel: { reply.close() }
    }
    func verifiedDevices() async throws -> [ProductNativeReadOnlyDevice] {
        guard let who=login.currentIdentity else { throw ProductNativeWire.Failure.notAdmitted }
        let captured=epoch
        _=try await read(.identify,for:who,epoch:captured)
        var cursor:String?, rows:[ProductNativeReadOnlyDevice]=[], accessPrefix:String?
        repeat {
            let page=try await read(.directory(after:cursor),for:who,epoch:captured)
            guard let list=page.devices else { throw ProductNativeWire.Failure.notAdmitted }
            var previous=cursor
            for row in list {
                guard previous.map({$0<row.id}) ?? true,let name=row.name,E.label(name),let os=row.platform,E.label(os),
                      row.online != nil,row.busy != nil else { throw ProductNativeWire.Failure.notAdmitted }
                let scope=try row.scope(who,wallNow:wall(),expires:page.expires)
                let prefix=scope.accessRevision.split(separator:".").last.map(String.init) // directory revision across pages
                if let accessPrefix,accessPrefix != prefix { throw ProductNativeWire.Failure.notAdmitted }
                accessPrefix=prefix
                rows.append(.init(label:name,scope:scope))
                previous=row.id
            }
            if let after=page.nextAfter {
                guard list.count==32,previous==after,after != cursor else { throw ProductNativeWire.Failure.notAdmitted }
            }
            cursor=page.nextAfter
        } while cursor != nil
        return rows
    }
    func revalidate(_ scope:ProductViewForeground.Scope) async throws -> ProductViewForeground.Lease {
        guard let who=login.currentIdentity,isCurrent(scope) else { throw ProductNativeWire.Failure.notAdmitted }
        let m=try await read(.revalidate(scope.deviceID),for:who,epoch:epoch)
        return try m.lease(identity:who,expected:scope,wallNow:wall())
    }

    func open(_ scope:ProductViewForeground.Scope,continuity:ProductViewForeground.Proof?) async throws -> ProductNativeReadOnlyChannel {
        guard let who=login.currentIdentity,isCurrent(scope) else { throw ProductNativeWire.Failure.notAdmitted }
        let captured=epoch
        if let continuity {
            guard let saved=intent,saved.scope==scope,saved.expires>ContinuousClock().now,
                  continuity.withBytes({Data($0)==saved.bytes}) else { throw ProductNativeWire.Failure.notAdmitted }
        }
        intent=nil // one attempted use; do not rotate until the fresh open is verified
        let pre=try await revalidate(scope)
        let req=try await request(.view(scope.deviceID),for:who,epoch:captured)
        let reply=try await send(req)
        return try await withTaskCancellationHandler {
            do {
                try matched(req,epoch:captured)
                try E.checkResponse(reply.response,target:target,mime:E.raster)
                // This transport is bound to one exact URLSession request, but the media
                // response carries neither JSON nonce nor revisions. Do not expose the body
                // until an independently signed after-open check matches the original scope.
                let post=try await revalidate(scope)
                try matched(req,epoch:captured)
                let time=wall()
                guard req.expires>time else { throw ProductNativeWire.Failure.notAdmitted }
                let expiry=min(pre.expiresAt,post.expiresAt,
                               ContinuousClock().now.advanced(by:.seconds(Int64(req.expires-time))))
                guard expiry>ContinuousClock().now else { throw ProductNativeWire.Failure.notAdmitted }
                let local=Self.random32()
                let marker=ProductViewForeground.Proof(bytes:Array(local),expiresAt:expiry)
                guard let marker else { throw ProductNativeWire.Failure.notAdmitted }
                intent=(scope,local,expiry) // local reopen intent, never an HTTP receipt
                reply.start()
                return .init(lease:.init(scope:scope,expiresAt:expiry),proof:marker,bytes:reply.bytes,close:reply.close)
            } catch {
                reply.close()
                throw error
            }
        } onCancel: { reply.close() }
    }
}

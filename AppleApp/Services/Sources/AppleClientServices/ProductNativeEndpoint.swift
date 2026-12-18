import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Read-only Software endpoint, not the cookie-authenticated browser gateway.
public enum ProductNativeEndpoint {
    public static let path = "/license/api/qfcore/native/v1"
    static let raster = "application/vnd.qfr.view-rgba.v1"
    static let json = "application/json; charset=utf-8"
    static let maxInteger: UInt64 = 9_007_199_254_740_991
    public enum Application: String, Sendable { case ios, ipados }
    public struct Target: Sendable {
        public let origin: String
        let application: Application
        private init(_ origin:String,_ application:Application) { self.origin=origin; self.application=application }
        public static func production(_ application:Application) -> Self { .init("https://app.qfremote.top",application) }
        // No exported arbitrary destination or testing override in the app composition.
        static func fixture(port:UInt16, _ application:Application = .ios) -> Self? {
            port > 0 ? .init("https://127.0.0.1:\(port)",application) : nil
        }
        var endpoint: URL { URL(string:origin+ProductNativeEndpoint.path)! }
    }
    public struct Identity: Equatable, Sendable {
        public let accountID, loginID: String
        public let generation: UInt64
        public init(accountID:String, loginID:String, generation:UInt64) {
            self.accountID=accountID; self.loginID=loginID; self.generation=generation
        }
        // ':' is forbidden in both ID fields by native-wire.cjs. Never hash or truncate either side.
        var generationScope: String { "\(loginID):\(generation)" }
        var valid: Bool { id(accountID) && id(loginID) && generation > 0 && generation <= maxInteger }
    }
    public struct Ticket: Sendable, CustomStringConvertible, CustomReflectable {
        let compact: String
        let publicKeySPKI: Data
        public init(compact:String,publicKeySPKI:Data) { self.compact=compact; self.publicKeySPKI=publicKeySPKI }
        public var description: String { "[redacted native short ticket]" }
        public var customMirror: Mirror { Mirror(self,children:[]) }
    }
    enum Action: Equatable {
        case identify, directory(after:String?), revalidate(String), view(String)
        var body: Data? {
            switch self {
            case .identify: return Data(#"{"action":"identify"}"#.utf8)
            case .directory(nil): return Data(#"{"action":"directory"}"#.utf8)
            case .directory(let after?):
                guard id(after) else { return nil }
                return Data("{\"action\":\"directory\",\"after\":\"\(after)\"}".utf8)
            case .revalidate(let device): return selected("revalidate",device)
            case .view(let device): return selected("view",device)
            }
        }
        private func selected(_ action:String,_ device:String) -> Data? {
            guard id(device) else { return nil }
            return Data("{\"action\":\"\(action)\",\"deviceId\":\"\(device)\"}".utf8)
        }
    }
    struct Request: CustomStringConvertible, CustomReflectable {
        let urlRequest: URLRequest
        let nonce: String
        let target: Target
        let identity: Identity
        let expires: UInt64
        let action: Action
        var description: String { "[redacted native HTTPS request]" }
        var customMirror: Mirror { Mirror(self,children:[]) }
    }
    private struct Claims: Decodable {
        let schema,audience,issuer,deployment,origin,channel,purpose,application: String
        let token_id,session_hash,account_id,login_id,proof_key: String
        let login_generation,issued_at_unix,expires_at_unix: UInt64
    }
    struct Metadata: Decodable {
        struct Login: Decodable {
            let account_id,login_id: String
            let login_generation,expires_at_ms: UInt64
        }
        struct Device: Decodable {
            let id,access_revision: String
            let binding_revision,valid_until_unix: UInt64
            let name,platform: String?
            let online,busy: Bool?
            func scope(_ identity:Identity,wallNow:UInt64,expires:UInt64) throws -> ProductViewForeground.Scope {
                guard ProductNativeEndpoint.id(id), binding_revision > 0, binding_revision <= maxInteger,
                      revision(access_revision), valid_until_unix > wallNow, valid_until_unix <= expires
                else { throw ProductNativeWire.Failure.notAdmitted }
                return ProductNativeEndpoint.scope(identity:identity,device:id,binding:binding_revision,revision:access_revision)
            }
        }
        let ok,view_available: Bool
        let schema,audience,channel,request_nonce: String
        let login: Login
        let devices: [Device]?
        let nextAfter: String?
        let device: Device?
        var expires: UInt64 { login.expires_at_ms / 1000 }
        func lease(identity:Identity,expected:ProductViewForeground.Scope,wallNow:UInt64) throws -> ProductViewForeground.Lease {
            guard view_available, let device, try device.scope(identity,wallNow:wallNow,expires:expires) == expected else {
                throw ProductNativeWire.Failure.notAdmitted
            }
            return .init(scope:expected,expiresAt:ContinuousClock().now.advanced(by:.seconds(Int64(device.valid_until_unix-wallNow))))
        }
    }

    static func makeRequest(_ action:Action,target:Target,ticket:Ticket,current:Identity,now:UInt64,randomness:Data,
                            sha256:(Data)->Data,sign:(Data)throws->Data) throws -> Request {
        guard current.valid, let body=action.body, randomness.count == 32, randomness.contains(where:{$0 != 0}),
              ticket.compact.utf8.count <= 3061 else { throw ProductNativeWire.Failure.notAdmitted }
        let parts=ticket.compact.split(separator:".",omittingEmptySubsequences:false)
        let p256=Data([0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,
                       0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00,0x04])
        guard parts.count==2, let payload=unbase64(parts[0]),payload.count<=2048,
              let sig=unbase64(parts[1]),sig.count==64,
              let c=try? JSONDecoder().decode(Claims.self,from:payload),
              c.schema=="qfr.native-session.v1",c.audience=="qfr.product-native.readonly.v1",
              id(c.issuer),id(c.deployment),hash(c.token_id),hash(c.session_hash),
              c.origin==target.origin,c.channel=="software",c.purpose=="readonly",c.application==target.application.rawValue,
              c.account_id==current.accountID,c.login_id==current.loginID,c.login_generation==current.generation,
              c.issued_at_unix>0,c.issued_at_unix<=now,c.expires_at_unix>now,
              c.expires_at_unix-c.issued_at_unix<=90, c.expires_at_unix <= maxInteger/1000,
              ticket.publicKeySPKI.count==91,ticket.publicKeySPKI.starts(with:p256),
              c.proof_key==base64URL(ticket.publicKeySPKI)
        else { throw ProductNativeWire.Failure.notAdmitted }
        let compactDigest=sha256(Data(ticket.compact.utf8)), bodyDigest=sha256(body), nonce=hex(randomness)
        guard compactDigest.count==32,bodyDigest.count==32 else { throw ProductNativeWire.Failure.notAdmitted }
        let stamp=String(now)
        let preimage=Data(["qfr.native-request/1",target.origin,path,"POST",hex(compactDigest),hex(bodyDigest),nonce,stamp,""]
            .joined(separator:"\n").utf8)
        let proof=try sign(preimage)
        guard proof.count==64 else { throw ProductNativeWire.Failure.notAdmitted }
        var req=URLRequest(url:target.endpoint,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:21)
        req.httpMethod="POST";req.httpBody=body;req.httpShouldHandleCookies=false
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        req.setValue("QFRNative1 "+ticket.compact,forHTTPHeaderField:"Authorization")
        req.setValue("v1.\(nonce).\(stamp).\(base64URL(proof))",forHTTPHeaderField:"X-QFR-Native-Proof")
        return .init(urlRequest:req,nonce:nonce,target:target,identity:current,expires:c.expires_at_unix,action:action)
    }

    static func checkResponse(_ response:HTTPURLResponse,target:Target,mime:String) throws {
        guard response.url?.absoluteString==target.endpoint.absoluteString,response.statusCode==200,
              response.value(forHTTPHeaderField:"Content-Type")==mime,
              response.value(forHTTPHeaderField:"X-Content-Type-Options")=="nosniff",
              response.value(forHTTPHeaderField:"Cross-Origin-Resource-Policy")=="same-origin",
              ["Content-Encoding","Set-Cookie","Set-Cookie2","X-QFR-View-Continuity","Location"].allSatisfy({
                    response.value(forHTTPHeaderField:$0)==nil }),
              (response.value(forHTTPHeaderField:"Cache-Control") ?? "").split(separator:",")
                .contains(where:{$0.trimmingCharacters(in:.whitespaces).lowercased()=="no-store"})
        else { throw ProductNativeWire.Failure.notAdmitted }
    }

    static func metadata(_ response:HTTPURLResponse,payload:Data,request:Request,wallNow:UInt64) throws -> Metadata {
        try checkResponse(response,target:request.target,mime:json)
        let m=try JSONDecoder().decode(Metadata.self,from:payload)
        let i=request.identity
        guard m.ok,m.schema=="qfr.product-native.v1",m.audience=="qfr.product-native.readonly.v1",m.channel=="software",
              m.request_nonce==request.nonce,m.login.account_id==i.accountID,m.login.login_id==i.loginID,
              m.login.login_generation==i.generation,m.login.expires_at_ms==request.expires*1000,m.expires>wallNow
        else { throw ProductNativeWire.Failure.notAdmitted }
        switch request.action {
        case .identify: guard m.device==nil,m.devices==nil,m.nextAfter==nil else { throw ProductNativeWire.Failure.notAdmitted }
        case .directory: guard m.device==nil,let list=m.devices,list.count<=32 else { throw ProductNativeWire.Failure.notAdmitted }
        case .revalidate(let id):
            guard m.devices==nil,m.nextAfter==nil,m.device?.id==id else { throw ProductNativeWire.Failure.notAdmitted }
        case .view: throw ProductNativeWire.Failure.notAdmitted
        }
        return m
    }
    static func scope(identity:Identity,device:String,binding:UInt64,revision:String) -> ProductViewForeground.Scope {
        .init(accountID:identity.accountID,loginGeneration:identity.generationScope,deviceID:device,
              bindingRevision:String(binding),accessRevision:revision)
    }
    static func id(_ x:String) -> Bool {
        func alnum(_ n:UInt8) -> Bool { (48...57).contains(n)||(65...90).contains(n)||(97...122).contains(n) }
        return x != "constructor" && x.utf8.count <= 96 && x.utf8.first.map(alnum)==true &&
            x.utf8.allSatisfy { alnum($0)||[45,46,95].contains($0) }
    }
    static func label(_ x:String) -> Bool {
        !x.isEmpty && x.utf16.count<=128 && x.trimmingCharacters(in:.whitespacesAndNewlines)==x &&
            !x.unicodeScalars.contains { (0...31).contains($0.value)||(127...159).contains($0.value) ||
                (0x202a...0x202e).contains($0.value)||(0x2066...0x2069).contains($0.value)||[60,62].contains($0.value) }
    }
    private static func revision(_ x:String) -> Bool {
        let chunks=x.split(separator:".",omittingEmptySubsequences:false)
        return chunks.count==4 && chunks.allSatisfy { s in UInt64(s).map { $0 <= maxInteger && String($0)==s } == true }
    }
    private static func hash(_ x:String) -> Bool {
        x.utf8.count==64 && x.utf8.contains(where:{$0 != 48}) && x.utf8.allSatisfy{(48...57).contains($0)||(97...102).contains($0)}
    }
    static func hex(_ x:Data) -> String { x.map{String(format:"%02x",Int($0))}.joined() }
    static func base64URL(_ x:Data) -> String {
        x.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_")
            .replacingOccurrences(of:"=",with:"")
    }
    private static func unbase64(_ x:Substring) -> Data? {
        let v=String(x).replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/")
        guard let decoded=Data(base64Encoded:v+String(repeating:"=",count:(4-v.count%4)%4)), !decoded.isEmpty,
              base64URL(decoded)==x else { return nil }
        return decoded
    }
}

import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The documented QFV1 read-only response format, not a grant or a login protocol.
public enum ProductNativeWire {
    public enum Failure: Error { case notAdmitted, malformed }

    private static let maxRecord = 20 + 960 * 540 * 4

    public struct Frame: Sendable {
        public let sequence: UInt64
        public let width, height: Int
        public let rgba: Data
    }

    public static func isTrustedOrigin(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme == "https" && parts.host == "app.qfremote.top" &&
            (parts.port ?? 443) == 443 && parts.user == nil && parts.password == nil &&
            parts.query == nil && parts.fragment == nil &&
            (parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/")
    }

    public struct Decoder {
        private var pending = Data()
        private var previous: UInt64 = 0
        private var failed = false
        public init() {}

        public mutating func append(_ bytes: Data) throws -> [Frame] {
            guard !failed else { throw Failure.malformed }
            guard bytes.count <= ProductNativeWire.maxRecord else { return try reject() }
            pending.append(bytes)
            var frames: [Frame] = []
            while pending.count >= 20 {
                let header = Array(pending.prefix(20))
                guard header.prefix(4).elementsEqual([81,70,86,49]) else { return try reject() }
                func read(_ start: Int, _ end: Int) -> UInt64 {
                    header[start..<end].reduce(0) { ($0 << 8) | UInt64($1) }
                }
                let seq = read(4,12), w = Int(read(12,16)), h = Int(read(16,20))
                guard seq > previous, seq <= 9_007_199_254_740_991, (1...960).contains(w),
                      (1...540).contains(h) else { return try reject() }
                let end = 20 + w*h*4
                if pending.count < end { break }
                frames.append(Frame(sequence:seq,width:w,height:h,rgba:Data(pending.dropFirst(20).prefix(end-20))))
                pending = Data(pending.dropFirst(end))
                previous = seq
            }
            return frames
        }

        public mutating func finish() throws {
            if failed || !pending.isEmpty || previous == 0 { let _: [Frame] = try reject() }
        }

        private mutating func reject() throws -> [Frame] {
            failed = true
            pending.removeAll(keepingCapacity:false)
            throw Failure.malformed
        }
    }
}

/// A service injected by the application's trusted native enrollment/bootstrap,
/// not by a URL, the legacy account screen, or a user-provided server value.
@MainActor public protocol ProductNativeReadOnlyGateway: AnyObject {
    var origin: URL { get }
    func isCurrent(_ scope: ProductViewForeground.Scope) -> Bool
    func invalidateIntent()
    func verifiedDevices() async throws -> [ProductNativeReadOnlyDevice]
    func revalidate(_ scope: ProductViewForeground.Scope) async throws -> ProductViewForeground.Lease
    func open(_ scope: ProductViewForeground.Scope,
              continuity: ProductViewForeground.Proof?) async throws -> ProductNativeReadOnlyChannel
}

public struct ProductNativeReadOnlyDevice: Equatable, Sendable, Identifiable {
    public let label: String
    public let scope: ProductViewForeground.Scope
    public var id: String { scope.deviceID }
    public init(label: String, scope: ProductViewForeground.Scope) {
        self.label = label
        self.scope = scope
    }
}

@MainActor public final class ProductNativeReadOnlyChannel {
    public let receipt: ProductViewForeground.Stream
    public let bytes: AsyncThrowingStream<Data, Error>
    private var release: (() -> Void)?

    /// Only the native endpoint adapter issues a stream after current scope checks.
    init(lease: ProductViewForeground.Lease, proof: ProductViewForeground.Proof,
         bytes: AsyncThrowingStream<Data, Error>, close: @escaping () -> Void) {
        self.receipt = .init(scope:lease.scope,mediaID:UUID().uuidString,grantedUntil:lease.expiresAt,proof:proof)
        self.bytes = bytes
        self.release = close
    }

    public func close() {
        let release = release
        self.release = nil
        release?()
    }
}

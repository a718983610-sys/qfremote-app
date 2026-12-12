import Foundation

public enum TransferError: Error, Equatable {
    case unauthorized, unavailable, outsideLimit, invalidName
}

public struct TransferContext {
    public let sessionID: String
    public let authorized: Bool
    public let live: Bool

    public init(sessionID: String, authorized: Bool, live: Bool) {
        self.sessionID = sessionID; self.authorized = authorized; self.live = live
    }

    public func validate() throws {
        guard !sessionID.isEmpty, authorized, live else { throw TransferError.unauthorized }
    }
}

public struct TransferEntry: Identifiable, Equatable {
    public let id: String
    public let name: String
    public let byteCount: Int
    public init(id: String, name: String, byteCount: Int) {
        self.id = id; self.name = name; self.byteCount = byteCount
    }
}

@MainActor public protocol FileSessionTransport {
    func list(context: TransferContext) async throws -> [TransferEntry]
    func upload(context: TransferContext, filename: String, data: Data,
                progress: @MainActor (Double) -> Void) async throws
    func download(context: TransferContext, id: String,
                  progress: @MainActor (Double) -> Void) async throws -> Data
}

public enum ClipboardReconciliation: Equatable {
    case unchanged, confirmReplacement
    public static func compare(local: String, incoming: String) -> Self {
        local == incoming ? .unchanged : .confirmReplacement
    }
}

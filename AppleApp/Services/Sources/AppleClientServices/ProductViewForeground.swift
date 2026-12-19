import Foundation

/// A view-only, in-process lifecycle. It does not interpret wire data or authorize a session.
/// Install ports only behind the authenticated product gateway and native decoder.
@MainActor public final class ProductViewForeground {
    public struct Scope: Equatable, Sendable {
        public let accountID, loginGeneration, deviceID, bindingRevision, accessRevision: String

        /// accessRevision binds entitlement, revocation and directory revision from trusted authority.
        public init(accountID: String, loginGeneration: String, deviceID: String,
                    bindingRevision: String, accessRevision: String) {
            self.accountID = accountID
            self.loginGeneration = loginGeneration
            self.deviceID = deviceID
            self.bindingRevision = bindingRevision
            self.accessRevision = accessRevision
        }

        fileprivate var valid: Bool {
            [accountID, loginGeneration, deviceID, bindingRevision, accessRevision]
                .allSatisfy { !$0.isEmpty && $0.utf8.count <= 256 }
        }
    }

    public struct Proof: Sendable, CustomStringConvertible, CustomReflectable {
        private let bytes: [UInt8]
        public let expiresAt: ContinuousClock.Instant

        public init?(bytes: [UInt8], expiresAt: ContinuousClock.Instant) {
            guard !bytes.isEmpty && bytes.count <= 512 else { return nil }
            self.bytes = bytes
            self.expiresAt = expiresAt
        }

        /// For the trusted resume adapter only. Do not log, serialize or persist the value.
        public func withBytes<T>(_ use: ([UInt8]) throws -> T) rethrows -> T { try use(bytes) }
        public var description: String { "[redacted continuity proof]" }
        public var customMirror: Mirror { Mirror(self, children: [:]) }
        fileprivate func isSameToken(as other: Proof) -> Bool { bytes == other.bytes }
    }

    public struct Lease: Sendable {
        public let scope: Scope
        public let expiresAt: ContinuousClock.Instant

        public init(scope: Scope, expiresAt: ContinuousClock.Instant) {
            self.scope = scope
            self.expiresAt = expiresAt
        }
    }

    /// Make this receipt only after the adapter validates the gateway's view-only open response.
    public struct Stream: Sendable {
        public let scope: Scope
        public let mediaID: String
        public let grantedUntil: ContinuousClock.Instant
        public let proof: Proof?

        public init(scope: Scope, mediaID: String, grantedUntil: ContinuousClock.Instant, proof: Proof?) {
            self.scope = scope
            self.mediaID = mediaID
            self.grantedUntil = grantedUntil
            self.proof = proof
        }

        fileprivate var validMediaID: Bool { !mediaID.isEmpty && mediaID.utf8.count <= 256 }
    }

    public struct FrameID: Equatable, Sendable {
        public let attempt: UUID
        public let mediaID: String
    }

    public enum Phase: Equatable { case idle, waitingForFreshFrame, viewing, suspended, revalidating, opening }
    public enum Stop { case explicit, logout, revoked, offline, transportFailure }

    public struct Ports {
        /// Synchronous native account generation/selection check. Network authority is separate.
        fileprivate let current: @MainActor (Scope) -> Bool
        fileprivate let revalidate: @MainActor (UUID, Scope) -> Void
        fileprivate let openReadOnly: @MainActor (UUID, Scope, Proof) -> Void
        fileprivate let cancel: @MainActor (UUID) -> Void
        fileprivate let retire: @MainActor (FrameID) -> Void
        fileprivate let clear: @MainActor () -> Void

        public init(current: @escaping @MainActor (Scope) -> Bool,
                    revalidate: @escaping @MainActor (UUID, Scope) -> Void,
                    openReadOnly: @escaping @MainActor (UUID, Scope, Proof) -> Void,
                    cancel: @escaping @MainActor (UUID) -> Void,
                    retire: @escaping @MainActor (FrameID) -> Void,
                    clear: @escaping @MainActor () -> Void) {
            self.current = current
            self.revalidate = revalidate
            self.openReadOnly = openReadOnly
            self.cancel = cancel
            self.retire = retire
            self.clear = clear
        }
    }

    private struct Active {
        let stream: Stream
        let frame: FrameID
    }

    private struct Retained {
        let stream: Stream
        let proof: Proof
        let until: ContinuousClock.Instant
    }

    private enum State {
        case idle
        case waiting(Active)
        case viewing(Active)
        case suspended(Retained)
        case revalidating(UUID, Retained)
        case opening(UUID, Retained, Lease)
    }

    private let ports: Ports?
    private let now: @MainActor () -> ContinuousClock.Instant
    private var foreground = false
    private var state: State = .idle

    public init(contract: ProductSessionContract = .unrecognized, ports: Ports? = nil,
                now: @escaping @MainActor () -> ContinuousClock.Instant = { ContinuousClock().now }) {
        self.ports = contract == .productSessionV1 ? ports : nil
        self.now = now
    }

    public var phase: Phase {
        switch state {
        case .idle: return .idle
        case .waiting: return .waitingForFreshFrame
        case .viewing: return .viewing
        case .suspended: return .suspended
        case .revalidating: return .revalidating
        case .opening: return .opening
        }
    }

    /// An explicit new selection is authorized by the caller, not by local continuity state.
    public func admitExplicitView(_ stream: Stream) -> FrameID? {
        guard let ports, foreground, case .idle = state, stream.scope.valid,
              stream.validMediaID, stream.grantedUntil > now(), ports.current(stream.scope) else { return nil }
        let frame = FrameID(attempt: UUID(), mediaID: stream.mediaID)
        state = .waiting(Active(stream: stream, frame: frame))
        return frame
    }

    public func enterBackground() {
        guard foreground else { return }
        foreground = false
        guard let ports else { return }
        let at = now()
        if case .viewing(let active) = state, let proof = active.stream.proof,
           ports.current(active.stream.scope) {
            let until = min(at.advanced(by: .seconds(90)), active.stream.grantedUntil, proof.expiresAt)
            if until > at {
                state = .suspended(Retained(stream: active.stream, proof: proof, until: until))
                ports.clear()
                ports.retire(active.frame)
                return
            }
        }
        // Revalidation does not consume the proof. Cancel this request and
        // keep the original deadline, but never retry after open has started.
        if case .revalidating(let request, let retained) = state,
           retained.until > at, ports.current(retained.stream.scope) {
            state = .suspended(retained)
            ports.clear()
            ports.cancel(request)
            return
        }
        if case .suspended = state { return }
        stop(.transportFailure)
    }

    public func enterForeground() {
        guard !foreground else { return }
        foreground = true
        guard let ports, case .suspended(let old) = state else { return }
        guard old.until > now(), ports.current(old.stream.scope) else { stop(.transportFailure); return }
        let id = UUID()
        state = .revalidating(id, old)
        ports.revalidate(id, old.stream.scope)
    }

    /// Complete a fresh gateway authorization before the one permitted open attempt.
    public func didRevalidate(_ id: UUID, lease: Lease?) {
        guard let ports, foreground, case .revalidating(let pending, let old) = state,
              pending == id else { return }
        let at = now()
        guard let lease, old.until > at, lease.expiresAt > at, lease.scope == old.stream.scope,
              ports.current(lease.scope) else { stop(.transportFailure); return }
        state = .opening(id, old, lease) // move first; duplicate callbacks cannot consume the proof again
        ports.openReadOnly(id, lease.scope, old.proof)
    }

    /// A late opened stream must be torn down, not merely ignored. A duplicate of
    /// the currently accepted receipt is ignored without tearing down that stream.
    public func didOpenReadOnly(_ id: UUID, stream: Stream) -> FrameID? {
        guard let ports else { return nil }
        let frame = FrameID(attempt: id, mediaID: stream.mediaID)
        guard foreground, case .opening(let pending, let old, let lease) = state, pending == id else {
            if stream.validMediaID && activeFrame != frame { ports.retire(frame) }
            return nil
        }
        let at = now()
        guard old.until > at, lease.expiresAt > at, stream.grantedUntil > at,
              stream.scope == lease.scope, ports.current(lease.scope), stream.validMediaID,
              stream.mediaID != old.stream.mediaID else {
            stop(.transportFailure)
            if stream.validMediaID { ports.retire(frame) }
            return nil
        }
        let proof = stream.proof.flatMap { $0.isSameToken(as: old.proof) ? nil : $0 }
        let revalidated = Stream(scope: stream.scope, mediaID: stream.mediaID,
                                  grantedUntil: min(stream.grantedUntil, lease.expiresAt), proof: proof)
        state = .waiting(Active(stream: revalidated, frame: frame))
        return frame
    }

    /// Only the native decoder/presenter calls this for a genuinely new frame.
    /// A navigation/status event, old texture, or cached image is not that callback.
    public func didPresentDecodedFrame(_ id: FrameID, sequence: UInt64) -> Bool {
        guard let ports, foreground, sequence > 0, case .waiting(let active) = state,
              id == active.frame else { return false }
        guard active.stream.grantedUntil > now(), ports.current(active.stream.scope) else {
            stop(.transportFailure)
            return false
        }
        state = .viewing(active)
        return true
    }

    /// Adapter request/first-frame timeouts and transport failures are terminal for this attempt.
    public func didFail(_ id: UUID) {
        switch state {
        case .revalidating(let pending, _) where pending == id: stop(.transportFailure)
        case .opening(let pending, _, _) where pending == id: stop(.transportFailure)
        case .waiting(let pending) where pending.frame.attempt == id: stop(.transportFailure)
        case .viewing(let pending) where pending.frame.attempt == id: stop(.transportFailure)
        default: break
        }
    }

    public func stop(_ reason: Stop) {
        let prior = state
        state = .idle
        guard let ports else { return }
        switch prior {
        case .idle:
            return
        case .waiting(let active), .viewing(let active):
            ports.clear()
            ports.retire(active.frame)
        case .revalidating(let pending, _), .opening(let pending, _, _):
            ports.clear()
            ports.cancel(pending)
        case .suspended:
            ports.clear()
        }
    }

    private var activeFrame: FrameID? {
        switch state {
        case .waiting(let active), .viewing(let active): return active.frame
        default: return nil
        }
    }
}
